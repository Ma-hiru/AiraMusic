use crate::error::PlaybackError;
use anyhow::Result;
use audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Async, Fft, FixedAsync, FixedSync, Indexing, Resampler, SincInterpolationParameters};

const CHUNK_FRAMES: usize = 512;

/// 按同一个采样率比例处理连续的交错 PCM。实例跨解码块复用，保留滤波状态和不足一块的输入。
pub struct PcmSampleRateConverter {
    inner: Box<dyn Resampler<f32>>,
    input_rate: u32,
    output_rate: u32,
    channels: usize,
    /// 尚未凑齐完整处理块的输入 PCM 跨多个 push 保留
    input: Vec<f32>,
    /// Rubato 本次产生的临时输出 PCM 每次处理后复用
    scratch: Vec<f32>,
    /// 当前音频累计输入了多少 Frame
    input_frames: u64,
    /// 当前音频已经交付了多少有效输出 Frame
    output_frames: u64,
    /// 还需要丢弃多少初始延迟 Frame
    delay_frames: usize,
}
impl PcmSampleRateConverter {
    pub fn new(input_rate: u32, output_rate: u32, channels: usize) -> Result<Self> {
        // FFT 需要输入和输出都是最简整数比例的整倍数。当两种采样率近似互质时，
        // 一个 FFT 块可能长达几百毫秒，改用固定比例运行的 Sinc，保持分块延迟可控。

        // 欧几里得算法，计算最大公约数
        // 这个信息后面决定是否适合使用 FFT 重采样器
        let mut gcd = input_rate;
        let mut divisor = output_rate;
        while divisor != 0 {
            (gcd, divisor) = (divisor, gcd % divisor);
        }

        // 根据采样率比例约分后的最小整数块大小选择算法(接近互质的话，使用fft算法，延迟太大)
        let inner: Box<dyn Resampler<f32>> = if input_rate.max(output_rate) / gcd <= 2048 {
            // Synchronous Resampler，使用固定比例
            Box::new(
                Fft::new(
                    input_rate as usize,
                    output_rate as usize,
                    // inner.input_frames_next() 才是每次真正应该提供的输入 Frame 数量
                    // 不要直接把 CHUNK_FRAMES 当作实际输入大小
                    CHUNK_FRAMES,
                    channels,
                    // 表示输入和输出的 Frame 数量都固定
                    // 固定比例重采样必须保证每批输入和输出严格符合采样率比例
                    // 即使将 Fft 改为 FixedSync::Input，虽然可以让每次调用固定接收较小的输入块
                    // 但内部 FFT 仍然需要满足采样率对应的最小块大小，可能仍然需要积累大量输入，并产生很大的滤波延迟
                    FixedSync::Both,
                )
                .map_err(PlaybackError::BuildResampler)?,
            )
        } else {
            // Asynchronous Resampler，允许重采样比例动态调整
            let ratio = f64::from(output_rate) / f64::from(input_rate); // 决定输出数量相对于输入数量的变化
            let chunk = (4096 / ratio.ceil() as usize).clamp(1, CHUNK_FRAMES);
            Box::new(
                Async::new_sinc(
                    ratio,
                    // 不是采样率比例，而是允许调整采样率比例的最大相对范围
                    // [ratio/max_resample_ratio_relative, ratio*max_resample_ratio_relative] = [ratio,ratio] = ratio
                    // 虽然使用了 Async，但实际不允许改变重采样比例, 源采样率和设备采样率确定后，整个音轨始终使用相同的比例
                    1.0,
                    &SincInterpolationParameters::default(),
                    chunk,
                    channels,
                    // 每次固定输入 Frame 数量，输出 Frame 数量根据重采样比例决定
                    // 上游是解码器，生产线程可以不断积累 PCM，凑出固定数量的输入 Frame，再交给重采样器
                    // Input 这种方式比较自然
                    FixedAsync::Input,
                )
                .map_err(PlaybackError::BuildResampler)?,
            )
        };

        let size = |frames: usize| {
            frames
                .checked_mul(channels)
                .ok_or(PlaybackError::BufferSizeOverflow)
        };

        Ok(Self {
            input_rate,
            output_rate,
            channels,
            input: Vec::with_capacity(size(inner.input_frames_max())?),
            scratch: vec![0.0; size(inner.output_frames_max())?], // 需要提前拥有完整的可写空间，因为 Rubato 会直接向它写入输出
            input_frames: 0,
            output_frames: 0,
            // Sinc 滤波器：
            // 它不是只使用当前一个 Sample，而是会结合附近的采样点计算输出
            // 因此，滤波器需要一定的内部状态和历史数据。
            // 在处理开始时，内部状态还没有积累完整的历史信息，所以会存在启动延迟
            delay_frames: inner.output_delay(), // 单位是输出 Frame
            inner,
        })
    }

    /// Rubato 按固定帧数处理，解码器却可能每次返回不同大小的块。
    /// 先凑齐下一批输入再转换，尾部不足一批的样本保留给下次调用。
    pub fn push(&mut self, mut samples: &[f32], output: &mut Vec<f32>) -> Result<()> {
        self.input_frames += (samples.len() / self.channels) as u64;
        let expected = self.expected_frames();
        while !samples.is_empty() {
            let needed = self.inner.input_frames_next() * self.channels;
            let count = (needed - self.input.len()).min(samples.len());
            // 浮点 PCM 中的 NaN 或无穷值会经滤波扩散到相邻样本，进入重采样器前按静音处理
            self.input.extend(
                samples[..count].iter().map(
                    |&sample| {
                        if sample.is_finite() { sample } else { 0.0 }
                    },
                ),
            );
            samples = &samples[count..];
            if self.input.len() == needed {
                self.process_chunk(None, expected, output)?;
                self.input.clear();
            }
        }

        Ok(())
    }

    /// EOF 时先送出不足一块的真实样本，再以零填充推出滤波器里的尾音。
    /// 按实际输入总帧数限制输出，填充出来的静音不计入媒体时长。
    pub fn finish(&mut self, output: &mut Vec<f32>) -> Result<()> {
        let expected = self.expected_frames();
        if !self.input.is_empty() {
            // 为什么不是直接把零追加到 input？
            // 其实两种思路都可以实现补零，但 Rubato 已经提供了：
            // Indexing::new().partial_len(x)
            // 所以没有必要自己扩展 Vec
            // 使用 partial_len 可以明确告诉重采样器哪些 Frame 是真实输入，哪些是补充的静音
            self.process_chunk(Some(self.input.len() / self.channels), expected, output)?;
            self.input.clear();
        }
        // 前面已经没有真实音频了
        // 但滤波器内部还可能保存着历史状态，需要继续处理才能把最后的有效音频数据输出出来
        // 补充静音不是为了延长歌曲，而是为了让滤波器把之前积累的有效信号完整输出
        // Indexing::new().partial_len(0)明确表示本次没有任何有效输入 Frame。
        // 整个输入块都按照静音处理。Rubato 官方专门支持这种用法，用于冲刷重采样器的延迟.
        // 因此，我们继续向它提供静音
        while self.output_frames < expected {
            self.process_chunk(Some(0), expected, output)?;
        }

        self.rest();
        Ok(())
    }

    /// 清空重采样器内部状态, 采样率一样可以复用同一个 Resampler
    fn rest(&mut self) {
        self.inner.reset();
        self.delay_frames = self.inner.output_delay();
        self.input_frames = 0;
        self.output_frames = 0;
    }

    /// 用累计帧数换算而不是对每个输入块单独取整，避免长音频逐块积累误差
    fn expected_frames(&self) -> u64 {
        let frames = (u128::from(self.input_frames) * u128::from(self.output_rate))
            .div_ceil(u128::from(self.input_rate));
        u64::try_from(frames).unwrap_or(u64::MAX)
    }

    fn process_chunk(
        &mut self,
        // 是否为不完整输入块，以及实际有效 Frame 数
        partial: Option<usize>,
        // 当前音轨应该输出的总 Frame 数
        expected: u64,
        // 最终输出 PCM 的缓冲区
        output: &mut Vec<f32>,
    ) -> Result<()> {
        let input_frames = partial.unwrap_or_else(|| self.inner.input_frames_next());
        // nterleavedSlice：把 Vec 包装成 Adapter
        let input = InterleavedSlice::new(&self.input, self.channels, input_frames)
            .map_err(PlaybackError::ResampleBuffer)?;
        let mut scratch = InterleavedSlice::new_mut(
            &mut self.scratch,
            self.channels,
            // 因为我们提前分配了一个可以容纳最大输出块的缓冲区
            // output_frames_next() 是下一次调用实际会写入的 Frame 数
            // output_frames_max() 是所有可能情况下最大的输出 Frame 数
            // 只要缓冲区满足最大值要求，就不需要每次重新调整它的大小
            // Rubato 的文档也明确区分了 next 和 max 两种 API
            self.inner.output_frames_max(),
        )
        .map_err(PlaybackError::ResampleBuffer)?;

        let indexing = partial.map(|frames| Indexing::new().partial_len(frames));
        let (_, frames) = self
            .inner
            .process_into_buffer(&input, &mut scratch, indexing.as_ref())
            .map_err(PlaybackError::Resample)?;

        // 重采样器起始会产生滤波延迟
        // 跨批次消耗这个偏移量，首个输出与音源开头对齐
        let skip = self.delay_frames.min(frames);
        self.delay_frames -= skip;

        // process_chunk() 不仅在 push() 中调用，也在 finish() 中调用
        // 在正常的 push() 完整块处理过程中，不需要expected
        // finish 时滤波器下一次处理静音，又产生了 x 个可用输出 Frame，expected 真正发挥作用的地方
        let frames = (frames - skip).min(
            usize::try_from(expected.saturating_sub(self.output_frames)).unwrap_or(usize::MAX),
        );
        output.extend_from_slice(
            &self.scratch[skip * self.channels..(skip + frames) * self.channels],
        );

        self.output_frames += frames as u64;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finish_keeps_the_exact_frame_count_across_pcm_block_boundaries() -> Result<()> {
        let input: Vec<_> = (0..5003)
            .flat_map(|frame| [(frame as f32 / 17.0).sin(), 0.0])
            .collect();
        for (source_rate, output_rate) in [(44_100, 48_000), (96_000, 44_100), (47_999, 48_000)] {
            let mut converter = PcmSampleRateConverter::new(source_rate, output_rate, 2)?;
            let mut chunked = Vec::new();
            for chunk in input.chunks(146) {
                converter.push(chunk, &mut chunked)?;
            }
            converter.finish(&mut chunked)?;

            let mut whole = Vec::new();
            converter.push(&input, &mut whole)?;
            converter.finish(&mut whole)?;
            assert_eq!(chunked, whole);
            let expected = (5003u64 * u64::from(output_rate)).div_ceil(u64::from(source_rate));
            assert_eq!(whole.len(), expected as usize * 2);
            assert!(whole.iter().skip(1).step_by(2).all(|&sample| sample == 0.0));
            assert!(
                whole[whole.len() - 16..]
                    .iter()
                    .any(|sample| sample.abs() > 0.25)
            );

            let mut short = Vec::new();
            converter.push(&[0.5, 0.0], &mut short)?;
            converter.finish(&mut short)?;
            let expected = output_rate.div_ceil(source_rate) as usize * 2;
            assert_eq!(short.len(), expected);
        }
        Ok(())
    }
}
