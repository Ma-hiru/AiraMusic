use crate::error::PlaybackError;
use anyhow::Result;
use cpal::{FromSample, Sample};
use ringbuf::{
    HeapCons, HeapProd, HeapRb,
    traits::{Consumer, Observer, Producer, Split},
    wrap::Wrap,
};
use std::{
    thread,
    time::{Duration, Instant},
};

/// 交错式 Pcm Ring Buffer（环形缓冲区）
/// 每个元素都是 Sample 而非 Frame
/// 负责连接 PCM 生产线程和 CPAL 音频消费线程
/// 它解决的不是音频解码问题，而是一个并发问题
/// SPSC（Single Producer Single Consumer，单生产者单消费者）
pub struct PcmRingBuffer<T = f32> {
    pub producer: PcmRingBufferProducer<T>,
    pub consumer: PcmRingBufferConsumer<T>,
}
impl PcmRingBuffer<f32> {
    /// 缓冲区容量按帧指定，底层按交错样本存储。
    /// 生产端留在解码线程，消费端交给 CPAL 回调，两端各自推进自己的读写游标。
    pub fn new(frames: usize, channels: usize) -> Result<Self> {
        let samples = frames
            .checked_mul(channels)
            .ok_or(PlaybackError::BufferSizeOverflow)?;
        // ringbuf 还提供 StaticRb，可以使用静态容量的存储空间
        // 这里使用 HeapRb 更方便，因为缓冲区容量可以根据采样率、声道数和缓冲时间动态计算
        let (producer, consumer) = HeapRb::new(samples).split();

        Ok(Self {
            producer: PcmRingBufferProducer {
                inner: producer,
                channels,
            },
            consumer: PcmRingBufferConsumer {
                inner: consumer,
                channels,
            },
        })
    }
}
impl<T> From<(PcmRingBufferProducer<T>, PcmRingBufferConsumer<T>)> for PcmRingBuffer<T> {
    fn from(value: (PcmRingBufferProducer<T>, PcmRingBufferConsumer<T>)) -> Self {
        Self {
            producer: value.0,
            consumer: value.1,
        }
    }
}
impl<T> From<PcmRingBuffer<T>> for (PcmRingBufferProducer<T>, PcmRingBufferConsumer<T>) {
    fn from(value: PcmRingBuffer<T>) -> Self {
        (value.producer, value.consumer)
    }
}

/// PCM 生产者
/// 负责将解码后的 PCM 帧写入 Ring Buffer
/// 生产端留在解码线程，消费端交给 CPAL 回调
pub struct PcmRingBufferProducer<T = f32> {
    inner: HeapProd<T>,
    channels: usize,
}
impl PcmRingBufferProducer<f32> {
    /// 写入当前能容纳的完整帧(frames)，返回实际写入的样本数(samples)
    /// 缓冲满时由调用者保留剩余样本，等有空位后继续写入
    pub fn push_frames_from_samples(&mut self, samples: &[f32]) -> usize {
        // 实际可以写入的Sample数
        let writable_samples = self.inner.vacant_len().min(samples.len());
        // 实际可以写入的帧数(%排除半帧)
        let writable_frames = writable_samples - writable_samples % self.channels;

        self.inner.push_slice(&samples[..writable_frames])
    }

    /// 当前至少能不能写入一个完整 Frame
    pub fn can_write_frame(&self) -> bool {
        self.inner.vacant_len() >= self.channels
    }

    /// 阻塞等待 Consumer 被销毁，然后销毁自己的 Producer 包装对象
    /// 最后返回尚未被 CPAL Callback 从 Ring Buffer 取走的数据
    pub fn take_unplayed(self) -> Result<Vec<f32>> {
        let timeout = Instant::now() + Duration::from_secs(5);
        // 等待旧 Consumer 被销毁
        while self.inner.read_is_held() {
            if Instant::now() >= timeout {
                return Err(PlaybackError::OutputStalled.into());
            }
            thread::sleep(Duration::from_millis(2));
        }

        // 消费当前的 Producer 包装对象，取回其内部持有的底层 Ring Buffer 引用
        // ringbuf 强制限制同一时间只有一个 Consumer
        let consumer = HeapCons::new(self.inner.into_rb_ref());

        let (first, second) = consumer.as_slices();
        let mut samples = Vec::with_capacity(first.len() + second.len());
        samples.extend_from_slice(first);
        samples.extend_from_slice(second);

        Ok(samples)
    }
}

/// PCM 消费者
/// 负责从 Ring Buffer 中读取 PCM 帧，并写入设备缓冲区
/// 生产端留在解码线程，消费端交给 CPAL 回调
pub struct PcmRingBufferConsumer<T = f32> {
    inner: HeapCons<T>,
    channels: usize,
}
impl PcmRingBufferConsumer<f32> {
    /// 直接将环形缓冲中的样本转换到设备缓冲，返回真正消费的 PCM 帧数
    pub fn read_frames_to_device<T: Sample + FromSample<f32>>(
        &mut self,
        output: &mut [T],
        next_gain: impl FnMut() -> f32,
    ) -> usize {
        self.read_frames_with_spectrum(output, next_gain, None)
    }

    pub(crate) fn read_frames_with_spectrum<T: Sample + FromSample<f32>>(
        &mut self,
        output: &mut [T],
        mut next_gain: impl FnMut() -> f32,
        mut spectrum: Option<&mut crate::analyzer::SpectrumCapture>,
    ) -> usize {
        // Ring Buffer 特有的现象：数据可能在物理内存中分成两段
        // 读位置跨过环形缓冲末尾时，可读数据分成前后两段。直接按顺序遍历，
        // 回调里不分配中间缓冲。复制结束后一次性释放已消费的槽位。
        let (first, second) = self.inner.as_slices();
        let mut total = first.iter().chain(second);
        let len = first.len() + second.len();

        let samples_to_output = output.len().min(len);
        let frames_to_output = samples_to_output - samples_to_output % self.channels;

        // 因为 Ring Buffer 里面可能没有足够的数据
        // 我们只能把已经有的数据填进去，剩余部分必须补静音
        let (pcm_samples, silence_samples) = output.split_at_mut(frames_to_output);
        for frame in pcm_samples.chunks_exact_mut(self.channels) {
            let gain = next_gain(); // 它每个 Frame 调用一次，而不是每个 Sample 调用一次
            let mut mono = 0.0;
            for (sample, &value) in frame.iter_mut().zip(total.by_ref()) {
                // 浮点 PCM 可能超幅或包含非有限值。整数格式的正满幅略小于 1.0，
                // 应用音量后先限幅，避免转换到 I24 等格式时产生越界值。
                let normalized = if value.is_finite() {
                    if spectrum.is_some() {
                        mono += value.clamp(-1.0, 1.0);
                    }
                    // 音量调整本质上就是振幅缩放
                    (value * gain).clamp(-1.0, 1.0 - f32::EPSILON / 2.0)
                } else {
                    0.0
                };
                *sample = T::from_sample(normalized);
            }
            // 以实际交给设备的帧为时钟。音量和补静音都不会改变频谱的输入。
            if let Some(capture) = &mut spectrum {
                capture.push(mono / self.channels as f32);
            }
        }
        self.inner.skip(frames_to_output);

        // 欠载时补到设备本次请求的长度
        // 无符号 PCM 的振幅中心在数值范围中间
        silence_samples.fill(T::EQUILIBRIUM);

        frames_to_output / self.channels
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_frames_aligned_across_ring_wrap_and_fills_unsigned_silence() -> Result<()> {
        let (mut producer, mut consumer) = PcmRingBuffer::new(2, 2)?.into();
        assert_eq!(producer.push_frames_from_samples(&[0.25, -0.25, 0.5]), 2);
        let mut first = [0.0; 3];
        assert_eq!(consumer.read_frames_to_device(&mut first, || 1.0), 1);
        assert_eq!(first, [0.25, -0.25, 0.0]);

        assert_eq!(
            producer.push_frames_from_samples(&[0.5, -0.5, 0.75, -0.75, 0.0, 0.0]),
            4
        );
        let mut remaining = [0u16; 6];
        assert_eq!(consumer.read_frames_to_device(&mut remaining, || 1.0), 2);
        assert_eq!(remaining, [49_152, 16_384, 57_344, 8192, 32_768, 32_768]);
        Ok(())
    }
}
