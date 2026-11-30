use crate::error::PlaybackError;
use crate::pcm::{
    PcmBlock, PcmChannelLayout, PcmProcessor, PcmRingBuffer, PcmRingBufferProducer, PcmSpec,
};
use crate::playback::output::AudioOutput;
use crate::playback::volume::Volume;
use cpal::traits::DeviceTrait;
use cpal::{Device, DeviceId};
use std::sync::Arc;
use std::time::Duration;
use symphonia::core::audio::Position;

const DEFAULT_VOLUME: f32 = 0.5;

#[derive(Clone, Debug)]
pub struct PlaybackOptions {
    /// None 跟随系统默认设备
    /// 指定设备时使用 output_devices 返回的 ID
    pub device_id: Option<String>,
    /// 线性增益，范围 0.0 到 1.0
    pub volume: f32,
}
impl Default for PlaybackOptions {
    fn default() -> Self {
        Self {
            device_id: None,
            volume: DEFAULT_VOLUME,
        }
    }
}

/// 播放一个 PCM 流，直到最后一帧预计输出完毕
/// 解码后的 PCM 由调用方提供，整个消费过程应在阻塞线程上运行
pub fn play(next_pcm: impl FnMut() -> anyhow::Result<Option<PcmBlock>>) -> anyhow::Result<()> {
    play_with_options(Default::default(), next_pcm)
}

/// 使用指定设备和初始音量播放
/// 采样率或声道数不匹配时，自动转换为设备支持的配置
pub fn play_with_options(
    options: PlaybackOptions,
    mut next_pcm: impl FnMut() -> anyhow::Result<Option<PcmBlock>>,
) -> anyhow::Result<()> {
    let Some(first) = next_pcm()? else {
        return Ok(());
    };
    PcmProcessor::validate_block(&first)?;

    let mut playback = Playback::open(&first.spec, options)?;
    playback.write(&first)?;

    while let Some(block) = next_pcm()? {
        playback.write(&block)?;
    }

    playback.finish()
}

/// 一条可持续写入的播放链路
/// 创建、写入、暂停、切换设备和排空由同一个生产线程串行调用
/// CPAL 回调只消费有界缓冲中的样本。销毁 Playback 会关闭输出流，可用于立即停止播放
///
/// ```text
/// Playback
///    └── OutputPipeline
///           ├── PcmProcessor
///           ├── BufferedOutput
///           │      ├── Ring Buffer Producer
///           │      └── AudioOutput
///           └── pending
/// ```
pub struct Playback {
    /// 解码器输出的原始 PCM 规格
    spec: PcmSpec,
    /// 当前目标音量
    volume: Arc<Volume>,
    /// 当前实际输出管线
    /// Some(OutputPipeline) → 正在管理一条播放链路
    /// None                → 播放链路已经释放
    pipeline: Option<OutputPipeline>,
    /// 是否处于暂停状态
    paused: bool,
    /// 旧设备累计播放时间
    /// 因为支持切换设备，所以需要记录累计时间，
    /// 以便在新设备上继续播放时，从新设备的当前播放位置开始
    previous_position: Duration,
    /// 旧设备累计欠载次数
    previous_underruns: u64,
}
impl Playback {
    /// 根据 Decoder 的源规格选择目标格式，初始化转换器和设备流
    /// 输出会在写入足够样本后启动，避免设备先于放入缓冲的 PCM 开始消费
    pub fn open(spec: &PcmSpec, options: PlaybackOptions) -> anyhow::Result<Self> {
        let channels = spec.channel_layout.channel_count();
        if spec.sample_rate == 0 || channels == 0 {
            return Err(PlaybackError::InvalidPcmBlock {
                frames: 0,
                channels,
                sample_rate: spec.sample_rate,
                samples: 0,
            }
            .into());
        }

        let volume = Arc::new(Volume::new(options.volume)?);
        let device = super::device::resolve_device(options.device_id.as_deref())?;
        let pipeline =
            OutputPipeline::open(&device, spec, options.device_id.is_none(), volume.clone())?;

        Ok(Self {
            spec: spec.clone(),
            volume,
            pipeline: Some(pipeline),
            paused: false,
            previous_position: Duration::ZERO,
            previous_underruns: 0,
        })
    }

    /// 返回实际送往设备的规格，播放结束并释放设备后返回 None。
    pub fn output_format(&self) -> Option<OutputFormat> {
        self.pipeline.as_ref().map(|pipeline| pipeline.sink.format)
    }

    /// 暂停期间积压的 PCM 留在当前队列里。恢复后再提交新的解码块。
    pub fn write(&mut self, block: &PcmBlock) -> anyhow::Result<()> {
        let pipeline = self.pipeline.as_mut().ok_or(PlaybackError::Finished)?;
        if self.paused {
            return Err(PlaybackError::Paused.into());
        }
        if block.spec != self.spec {
            return Err(PlaybackError::PcmSpecChanged {
                expected: self.spec.clone(),
                actual: block.spec.clone(),
            }
            .into());
        }
        PcmProcessor::validate_block(block)?;
        pipeline.sink.output.check_error()?;

        pipeline.enqueue_pending()?;
        let mut output = pipeline.processor.process(&block.samples)?;
        let result = pipeline.sink.enqueue(&mut output);
        // 如果设备途中失败，保留这一块未提交的后半段，便于排空重试或切换设备
        pipeline.pending.extend_from_slice(output);
        
        result
    }

    /// 设置线性增益。设备在下一次回调开始过渡，队列中的 PCM 会随之改变音量。
    pub fn set_volume(&self, volume: f32) -> anyhow::Result<()> {
        self.volume.set(volume)
    }

    /// 暂停设备消费，保留尚未交给设备的样本以及重采样器状态。
    pub fn pause(&mut self) -> anyhow::Result<()> {
        let pipeline = self.pipeline.as_ref().ok_or(PlaybackError::Finished)?;
        if !self.paused && pipeline.sink.started {
            pipeline.sink.output.pause()?;
        }
        self.paused = true;
        Ok(())
    }

    /// 恢复时先送出暂停切换设备期间保留的 PCM，之后才接收新的解码块。
    pub fn resume(&mut self) -> anyhow::Result<()> {
        let pipeline = self.pipeline.as_mut().ok_or(PlaybackError::Finished)?;
        if self.paused {
            if pipeline.sink.started {
                pipeline.sink.output.start()?;
            }
            self.paused = false;
            pipeline.enqueue_pending()?;
            pipeline.sink.start_if_ready(true)?;
        }
        Ok(())
    }

    /// 在写入块的间隙切换设备。目标设备先完成配置和开流，失败时原播放链路仍可继续用。
    /// 播放中先让原设备播完已提交的 PCM，暂停时则把尚未消费的 PCM 迁移到新设备。
    /// 新设备使用新的采样率、声道数和重采样状态，播放时钟接着原位置继续累计。
    pub fn set_output_device(&mut self, id: Option<&str>) -> anyhow::Result<()> {
        let active = self.pipeline.as_mut().ok_or(PlaybackError::Finished)?;
        let device = super::device::resolve_device(id)?;
        let follows_default = id.is_none();
        if let (Some(current), Ok(requested)) = (&active.device_id, device.id())
            && *current == requested
            && active.follows_default == follows_default
        {
            return active.sink.output.check_error();
        }

        let replacement =
            OutputPipeline::open(&device, &self.spec, follows_default, self.volume.clone())?;
        if self.paused {
            let format = replacement.sink.format;
            let mut bridge = PcmProcessor::new(
                &active.spec,
                format.sample_rate,
                usize::from(format.channels),
            )?;
            let tail = active.processor.finish()?.to_vec();
            let previous = std::mem::replace(active, replacement);
            self.previous_position += previous.sink.position();
            self.previous_underruns += previous.sink.output.underruns();
            // 环中尚未消费的样本始终先于重采样器尾部。更换流后取回它们，
            // 按旧设备的 PCM 规格转换为新设备的规格，等恢复时优先送出。
            let mut pending = previous.sink.take_unplayed()?;
            pending.extend_from_slice(&previous.pending);
            pending.extend_from_slice(&tail);
            active.pending = bridge.process(&pending)?.to_vec();
            active.pending.extend_from_slice(bridge.finish()?);
        } else {
            active.drain()?;
            let previous = std::mem::replace(active, replacement);
            self.previous_position += previous.sink.position();
            self.previous_underruns += previous.sink.output.underruns();
        }
        Ok(())
    }

    /// 以设备回调消费过的真实 PCM 帧计算进度。每次换设备前累计旧设备的时长，
    /// 后续按新设备的采样率换算，避免采样率变化导致进度跳回。
    pub fn progress(&self) -> PlaybackProgress {
        let mut progress = PlaybackProgress {
            position: self.previous_position,
            underruns: self.previous_underruns,
            ..Default::default()
        };
        if let Some(pipeline) = &self.pipeline {
            let sink = &pipeline.sink;
            let output_frames = sink.output.rendered_frames();
            progress.position += frame_duration(output_frames, sink.format.sample_rate);
            let queued = sink.submitted_frames.saturating_sub(output_frames);
            let pending = (pipeline.pending.len() / usize::from(sink.format.channels)) as u64;
            progress.buffered = frame_duration(queued + pending, sink.format.sample_rate);
            progress.underruns += sink.output.underruns();
            progress.buffering = !self.paused && sink.started && sink.output.is_starved();
        }
        progress
    }

    /// 刷出重采样器的剩余样本，等队列和设备尾音排空，然后释放输出流。
    /// 暂停时先恢复才能排空，重复完成一个已经结束的流是无操作。
    pub fn finish(&mut self) -> anyhow::Result<()> {
        let Some(pipeline) = &mut self.pipeline else {
            return Ok(());
        };
        if self.paused {
            return Err(PlaybackError::Paused.into());
        }
        pipeline.drain()?;
        self.previous_position += pipeline.sink.position();
        self.previous_underruns += pipeline.sink.output.underruns();
        self.pipeline = None;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PlaybackProgress {
    /// CPAL 已消费的有效 PCM 时长，不包含补齐的静音或设备自身的延迟。
    pub position: Duration,
    /// 已完成转换且仍等待读取的 PCM 时长。
    pub buffered: Duration,
    /// 连续缺数据的多个回调只计为一次欠载。
    pub underruns: u64,
    pub buffering: bool,
}

/// 实际输出spec
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutputFormat {
    pub sample_rate: u32,
    pub channels: u16,
}

/// 实际输出管线
/// 从原始 PCM 到某一个具体输出设备的完整转换与输出链路
struct OutputPipeline {
    /// 负责声道变换和重采样
    processor: PcmProcessor,
    /// 环形缓冲区
    sink: BufferedOutput,
    /// 当前使用的设备
    device_id: Option<DeviceId>,
    /// 是否跟随系统默认设备
    follows_default: bool,
    /// 当前输出 PCM 的规格
    spec: PcmSpec,
    /// 已经处理完成，但尚未提交到 Ring Buffer 的 PCM
    /// Ring Buffer 有容量限制的 专门保存已经处理完成，但还没成功提交到 Ring Buffer 的 PCM
    pending: Vec<f32>,
}
impl OutputPipeline {
    fn open(
        device: &Device,
        spec: &PcmSpec,
        follows_default: bool,
        volume: Arc<Volume>,
    ) -> anyhow::Result<Self> {
        let device_config = super::device::resolve_device_config(device, spec)?;
        let format = OutputFormat {
            sample_rate: device_config.sample_rate(),
            channels: device_config.channels(),
        };
        let format_channels = usize::from(format.channels);
        let format_layout = match format_channels {
            1 | 2 => PcmChannelLayout::Discrete(format_channels),
            count if count == spec.channel_layout.channel_count() => spec.channel_layout.clone(),
            _ => {
                let mut positions = vec![None; format_channels];
                positions[0] = Some(Position::FRONT_LEFT.bits());
                positions[1] = Some(Position::FRONT_RIGHT.bits());
                PcmChannelLayout::Custom(positions.into_boxed_slice())
            }
        };

        let processor = PcmProcessor::new(spec, format.sample_rate, format_channels)?;
        let (buffer_producer, buffer_consumer) = PcmRingBuffer::new(
            // // 最多缓存约 200 ms。缓冲按帧计时，同采样率的单声道和双声道使用相同的时间预算
            format.sample_rate.div_ceil(5) as usize,
            format_channels,
        )?
        .into();
        let output = AudioOutput::new(device, device_config, buffer_consumer, volume)?;

        Ok(Self {
            processor,
            sink: BufferedOutput {
                format,
                producer: buffer_producer,
                output,
                submitted_frames: 0,
                started: false,
            },
            device_id: device.id().ok(),
            follows_default,
            spec: PcmSpec {
                sample_rate: format.sample_rate,
                channel_layout: format_layout,
            },
            pending: Vec::new(),
        })
    }

    fn enqueue_pending(&mut self) -> anyhow::Result<()> {
        let len = self.pending.len();
        let mut remaining = self.pending.as_slice();
        let result = self.sink.enqueue(&mut remaining);
        let written = len - remaining.len();
        self.pending.drain(..written);
        result
    }

    fn drain(&mut self) -> anyhow::Result<()> {
        self.sink.output.begin_drain();
        let result = (|| {
            self.pending.extend_from_slice(self.processor.finish()?);
            self.enqueue_pending()?;
            self.sink.start_if_ready(true)?;
            self.sink.output.drain(self.sink.submitted_frames)
        })();
        if result.is_err() {
            self.sink.output.cancel_drain();
        }
        result
    }
}

/// 包含约 200ms 的环形缓冲区和 CPAL 输出流
///
/// AudioOutput 负责 CPAL Stream 本身
/// BufferedOutput 则负责：
/// - 向 Ring Buffer 写入 PCM
/// - Ring Buffer 满时等待
/// - 记录已经提交的 Frame 数
/// - 决定什么时候启动设备
/// - 排空时协调底层输出
///
/// ```text
/// BufferedOutput
///     ├── Producer
///     │     └── 向 Ring Buffer 写入 PCM
///     │
///     ├── AudioOutput
///     │     └── 管理 CPAL Stream
///     │
///     ├── submitted_frames
///     │     └── 记录累计提交量
///     │
///     └── started
///           └── 记录是否启动过 Stream
/// ```
struct BufferedOutput {
    format: OutputFormat,
    producer: PcmRingBufferProducer,
    output: AudioOutput,
    submitted_frames: u64,
    started: bool,
}
impl BufferedOutput {
    /// 循环向 Ring Buffer 写入
    /// 缓冲区满了就等待 CPAL 消费，出现空位后继续提交。
    fn enqueue(&mut self, samples: &mut &[f32]) -> anyhow::Result<()> {
        let channels = usize::from(self.format.channels);
        while !samples.is_empty() {
            self.output.check_error()?;
            let written = self.producer.push_frames_from_samples(samples);
            if written == 0 {
                // 块可能大于环形缓冲。生产线程等一帧空位后继续写入同一块，
                // 避免丢弃尚未排队的数据，也避免在解码线程上无限堆积 PCM。
                self.output.wait_until(|| self.producer.can_write_frame())?;
                continue;
            }
            *samples = &samples[written..];
            self.submitted_frames += (written / channels) as u64;
            self.start_if_ready(false)?;
        }
        Ok(())
    }

    /// 先积累约 50ms PCM，再启动 Stream，降低初始欠载概率
    fn start_if_ready(&mut self, force: bool) -> anyhow::Result<()> {
        // 首次攒够约 50 ms 再播放。EOF 或恢复时也允许播出不足预填阈值的短音频。
        let threshold = u64::from(self.format.sample_rate.div_ceil(20));
        if !self.started
            && self.submitted_frames > 0
            && (force || self.submitted_frames >= threshold)
        {
            self.output.start()?;
            self.started = true;
        }
        Ok(())
    }

    fn position(&self) -> Duration {
        frame_duration(self.output.rendered_frames(), self.format.sample_rate)
    }

    /// 销毁旧 Stream，释放 Consumer，再由 Producer 接管读取，取回未消费的数据
    fn take_unplayed(self) -> anyhow::Result<Vec<f32>> {
        drop(self.output);
        self.producer.take_unplayed()
    }
}

fn frame_duration(frames: u64, sample_rate: u32) -> Duration {
    let rate = u64::from(sample_rate);
    Duration::new(
        frames / rate,
        ((frames % rate) * 1_000_000_000 / rate) as u32,
    )
}
