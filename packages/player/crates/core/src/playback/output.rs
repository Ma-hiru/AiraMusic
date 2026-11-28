use super::volume::{GainRamp, Volume};
use crate::analyzer::{SpectrumCapture, SpectrumHub, SpectrumWorker};
use crate::error::PlaybackError;
use crate::pcm::PcmRingBufferConsumer;
use anyhow::Result;
use cpal::{
    Device, ErrorKind, FromSample, I24, OutputCallbackInfo, SampleFormat, SizedSample, Stream,
    StreamConfig, SupportedStreamConfig, U24,
    traits::{DeviceTrait, StreamTrait},
};
use std::{
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const POLL_INTERVAL: Duration = Duration::from_millis(2);
pub(super) const STALL_TIMEOUT: Duration = Duration::from_secs(5);

/// 持有设备输出流，流的生命周期覆盖写入 PCM 和等待尾音两段过程。
pub(super) struct AudioOutput {
    /// 持有音频输出会话，管理播放和暂停
    /// Stream 必须一直存活，回调才能持续工作
    /// ```text
    /// Stream
    ///   └── Callback Closure
    ///         ├── PcmRingBufferConsumer
    ///         ├── GainRamp
    ///         ├── Volume
    ///         └── OutputProgress
    /// ```
    stream: Stream,
    /// 监控音频消费进度、欠载和尾音
    /// 有两个不同的执行环境需要访问它
    /// - AudioOutput 所在的控制线程
    /// - CPAL Callback 所在线程
    progress: Arc<AudioOutputProgress>,
    /// 保存异步回调产生的致命错误
    error: Arc<OnceLock<cpal::Error>>,
    spectrum: Option<SpectrumWorker>,
}
impl AudioOutput {
    pub fn new(
        // 指定输出设备
        device: &Device,
        // 指定输出配置
        config: SupportedStreamConfig,
        // 提供 PCM
        consumer: PcmRingBufferConsumer,
        // 控制输出音量
        volume: Arc<Volume>,
        spectrum: Option<(SpectrumHub, u64)>,
    ) -> Result<Self> {
        let progress = Arc::new(AudioOutputProgress {
            origin: Instant::now(),
            rendered_frames: AtomicU64::new(0),
            tail_deadline_nanos: AtomicU64::new(0),
            draining: AtomicBool::new(false),
            starved: AtomicBool::new(false),
            underruns: AtomicU64::new(0),
        });
        let error = Arc::new(OnceLock::new());
        let (capture, spectrum) = match spectrum {
            Some((hub, session)) => match SpectrumWorker::spawn(hub, session, config.sample_rate())
            {
                Ok((capture, worker)) => (Some(capture), Some(worker)),
                Err(error) => {
                    tracing::warn!(%error, "could not start audio spectrum worker");
                    (None, None)
                }
            },
            None => (None, None),
        };

        // 内部样本始终是 f32，创建输出流时根据设备格式选定回调的样本类型，
        // 每次回调直接写入 CPAL 提供的缓冲区。
        macro_rules! build {
            ($sample:ty) => {
                Self::build_stream::<$sample>(
                    device,
                    config.config(),
                    consumer,
                    progress.clone(),
                    error.clone(),
                    volume,
                    capture,
                )
            };
        }
        let stream = match config.sample_format() {
            SampleFormat::F32 => build!(f32),
            SampleFormat::F64 => build!(f64),
            SampleFormat::I8 => build!(i8),
            SampleFormat::I16 => build!(i16),
            SampleFormat::I24 => build!(I24),
            SampleFormat::I32 => build!(i32),
            SampleFormat::I64 => build!(i64),
            SampleFormat::U8 => build!(u8),
            SampleFormat::U16 => build!(u16),
            SampleFormat::U24 => build!(U24),
            SampleFormat::U32 => build!(u32),
            SampleFormat::U64 => build!(u64),
            format => return Err(PlaybackError::UnsupportedSampleFormat(format).into()),
        }
        .map_err(PlaybackError::BuildOutputStream)?;

        Ok(Self {
            stream,
            progress,
            error,
            spectrum,
        })
    }

    pub fn start(&self) -> Result<()> {
        self.check_error()?;
        self.stream
            .play()
            .map_err(PlaybackError::StartOutputStream)?;
        if let Some(spectrum) = &self.spectrum {
            spectrum.activate();
        }

        Ok(())
    }

    pub fn pause(&self) -> Result<()> {
        self.check_error()?;
        self.stream
            .pause()
            .map_err(PlaybackError::PauseOutputStream)?;
        if let Some(spectrum) = &self.spectrum {
            spectrum.suspend();
        }

        Ok(())
    }

    pub fn check_error(&self) -> Result<()> {
        if let Some(error) = self.error.get() {
            return Err(PlaybackError::OutputStream(error.clone()).into());
        }

        Ok(())
    }

    pub fn rendered_frames(&self) -> u64 {
        self.progress.rendered_frames.load(Ordering::Acquire)
    }

    pub fn underruns(&self) -> u64 {
        self.progress.underruns.load(Ordering::Relaxed)
    }

    pub fn is_starved(&self) -> bool {
        self.progress.starved.load(Ordering::Relaxed)
    }

    pub fn begin_drain(&self) {
        self.progress.draining.store(true, Ordering::Release);
    }

    pub fn cancel_drain(&self) {
        self.progress.draining.store(false, Ordering::Release);
    }

    /// 在生产线程上等待设备释放缓冲空间或输出完成。超时根据消费进度计算，
    /// 播放正常推进时会延后超时点，防止设备停止回调后生产线程一直挂起
    pub fn wait_until(&self, mut ready: impl FnMut() -> bool) -> Result<()> {
        let mut last_rendered = self.progress.rendered_frames.load(Ordering::Acquire);
        let mut last_progress = Instant::now();
        loop {
            self.check_error()?;
            if ready() {
                return Ok(());
            }

            let rendered = self.progress.rendered_frames.load(Ordering::Acquire);
            if rendered != last_rendered {
                last_rendered = rendered;
                last_progress = Instant::now();
            } else if last_progress.elapsed() >= STALL_TIMEOUT {
                return Err(PlaybackError::OutputStalled.into());
            }

            thread::sleep(POLL_INTERVAL);
        }
    }

    /// 生产线程提交的 PCM，已经全部被 CPAL 消费
    pub fn drain(&self, submitted_frames: u64) -> Result<()> {
        self.wait_until(|| self.is_drained(submitted_frames))
    }

    pub fn is_drained(&self, submitted_frames: u64) -> bool {
        self.rendered_frames() >= submitted_frames
            && self.progress.origin.elapsed()
                >= Duration::from_nanos(self.progress.tail_deadline_nanos.load(Ordering::Relaxed))
    }

    fn build_stream<T: SizedSample + FromSample<f32>>(
        device: &Device,
        config: StreamConfig,
        mut consumer: PcmRingBufferConsumer,
        progress: Arc<AudioOutputProgress>,
        stream_error: Arc<OnceLock<cpal::Error>>,
        volume: Arc<Volume>,
        mut spectrum: Option<SpectrumCapture>,
    ) -> Result<Stream, cpal::Error> {
        let sample_rate = config.sample_rate;
        let channels = usize::from(config.channels);
        let mut gain = GainRamp::new(volume.get(), sample_rate);
        device.build_output_stream(
            config,
            move |// 设备输出缓冲区
                  output: &mut [T],
                  info| {
                // 音频回调只处理音量、转换和搬运样本、补静音以及更新原子计数
                // 解码、等待缓冲空位和处理错误都由生产线程完成
                gain.set_target(volume.get());
                let capture = spectrum.as_mut().filter(|capture| capture.enabled());
                let frames = consumer.read_frames_with_spectrum(output, || gain.next(), capture);
                progress.record(frames, output.len() / channels, sample_rate, info);
            },
            move |error| {
                // 这几类通知不代表流已停止。保留首个致命错误，后续写入和等待都能读到它。
                if !matches!(
                    error.kind(),
                    ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied | ErrorKind::Xrun
                ) {
                    let _ = stream_error.set(error);
                }
            },
            // 等待底层音频后端完成 Stream 初始化的超时时间
            Some(STALL_TIMEOUT),
        )
    }
}

struct AudioOutputProgress {
    /// 当前输出流的单调时钟起点
    origin: Instant,
    /// 已经被输出回调消费的 PCM Frame 总数
    /// 有多少个完整 Frame 已经从 Ring Buffer 读取，并交给了 CPAL 输出回调
    /// 不是音频播放时间，也不是设备 DAC 已经输出的 Frame 数
    rendered_frames: AtomicU64,
    /// 最后一批有效 PCM 预计播放完成的时间
    /// 最后一批有效 PCM 预计什么时候播放完毕
    /// 存储的不是系统时间戳，而是相对于 origin 的纳秒数
    tail_deadline_nanos: AtomicU64,
    /// 是否进入 EOF 排空阶段
    draining: AtomicBool,
    /// 最近一次回调是否出现 PCM 不足
    starved: AtomicBool,
    /// 累计发生了多少次欠载事件
    underruns: AtomicU64,
}
impl AudioOutputProgress {
    fn record(
        &self,
        frames: usize,
        requested_frames: usize,
        sample_rate: u32,
        info: &OutputCallbackInfo,
    ) {
        // EOF 后设备仍会拉数据。这时的静音属于正常排空，不计为欠载。
        // 连续几个回调缺数据只计为一次，供外层判断是否需要等缓冲恢复。
        let starved = frames < requested_frames && !self.draining.load(Ordering::Acquire);
        let was_starved = self.starved.swap(starved, Ordering::Relaxed);
        if starved && !was_starved {
            self.underruns.fetch_add(1, Ordering::Relaxed);
        }
        if frames == 0 {
            return;
        }

        // CPAL 的两个时间戳属于同一个设备时钟。将它们的差值加到当前单调时钟，
        // 再加上有效 PCM 的时长，得到这一批最后一帧预计播完的时间。
        let timestamp = info.timestamp();
        let device_delay = timestamp.playback.duration_since(timestamp.callback);
        let audio_duration = Duration::from_secs_f64(frames as f64 / f64::from(sample_rate));
        let deadline = self
            .origin
            .elapsed()
            .saturating_add(device_delay)
            .saturating_add(audio_duration);
        let deadline_nanos = u64::try_from(deadline.as_nanos()).unwrap_or(u64::MAX);

        // 先更新尾音时间，再发布已消费帧数。生产线程看到最终帧数时能读到对应的时间。
        self.tail_deadline_nanos
            .fetch_max(deadline_nanos, Ordering::Relaxed);
        self.rendered_frames
            .fetch_add(frames as u64, Ordering::Release);
    }
}
