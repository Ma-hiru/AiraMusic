use super::{AudioInput, PlaybackSnapshot, PlaybackState};
use crate::{
    analyzer::SpectrumHub,
    decoder::{DecoderAudio, SymphoniaDecoder},
    error::{ControllerError, DecodeError},
    pcm::PcmBlock,
    playback::{Playback, PlaybackOptions},
    source::{self, SourceAudioInput, SourceReadProgress},
};
use anyhow::Result;
use reqwest::Client;
use std::{future::pending, sync::Arc, time::Duration};
use tokio::{runtime::Handle, task::JoinHandle};
use tokio_util::sync::CancellationToken;

/// 一个会话对应一次音源打开。控制线程持有输出流，解码器则在需要探测、读取或定位时
/// 移交给阻塞任务。每次只存在一项解码任务，既保持容器状态的顺序，也限制预解码量。
pub(super) struct AudioSession {
    pub(super) id: u64,
    pub(super) input: Arc<AudioInput>,
    pub(super) playback: Option<Playback>,
    cancellation: CancellationToken,
    job: Option<JoinHandle<Result<DecoderUpdate>>>,
    decoder: Option<SymphoniaDecoder>,
    /// 音源下载进度；解码器被移入阻塞任务时仍可读取
    source_progress: Option<Arc<SourceReadProgress>>,
    track: Option<TrackInfo>,
    intent: PlayIntent,
    /// 暂停时可能已有一次解码在途。保留它返回的块，恢复时先写这一块。
    pending_pcm: Option<PcmBlock>,
    /// 定位期间可以更新目标；只应用最后一次请求对应的结果。
    seek_target: Option<Duration>,
    position_base: Duration,
    played_before_output: Duration,
    eof: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PlayIntent {
    Ready,
    Playing,
    Paused,
}

struct TrackInfo {
    duration: Option<Duration>,
    seekable: bool,
}

pub(super) struct DecoderUpdate {
    decoder: SymphoniaDecoder,
    outcome: DecoderOutcome,
}

enum DecoderOutcome {
    Opened,
    Pcm(Result<Option<PcmBlock>>),
    Seeked(Duration, Result<()>),
}

impl AudioSession {
    pub(super) fn open(id: u64, input: Arc<AudioInput>, client: Client, runtime: &Handle) -> Self {
        let cancellation = CancellationToken::new();
        let source_input = input.clone();
        let source_cancellation = cancellation.clone();
        let job = runtime.spawn(async move {
            let input = match source_input.as_ref() {
                AudioInput::Local { path, format_hint } => SourceAudioInput::Local {
                    path: path.clone(),
                    format_hint: format_hint.clone(),
                },
                AudioInput::Http {
                    url,
                    headers,
                    format_hint,
                } => SourceAudioInput::Http {
                    client: &client,
                    url: url.clone(),
                    headers: headers.clone(),
                    format_hint: format_hint.clone(),
                },
            };
            let reader = source::open(input, &source_cancellation).await?;

            // 探测容器也会读取 HTTP 响应体。它和后续解码、定位都要在 Tokio 阻塞线程运行，
            // 让异步下载任务可以继续供给数据。
            tokio::task::spawn_blocking(move || {
                Ok(DecoderUpdate {
                    decoder: SymphoniaDecoder::open(reader)?,
                    outcome: DecoderOutcome::Opened,
                })
            })
            .await
            .map_err(ControllerError::DecoderTask)?
        });

        Self {
            id,
            input,
            playback: None,
            cancellation,
            job: Some(job),
            decoder: None,
            source_progress: None,
            track: None,
            intent: PlayIntent::Ready,
            pending_pcm: None,
            seek_target: None,
            position_base: Duration::ZERO,
            played_before_output: Duration::ZERO,
            eof: false,
        }
    }

    pub(super) fn play(&mut self) -> Result<()> {
        if let Some(playback) = &mut self.playback {
            playback.resume_output()?;
        }
        self.intent = PlayIntent::Playing;
        Ok(())
    }

    pub(super) fn pause(&mut self) -> Result<()> {
        if let Some(playback) = &mut self.playback {
            playback.pause()?;
        }
        self.intent = PlayIntent::Paused;
        Ok(())
    }

    pub(super) fn seek(&mut self, position: Duration) -> Result<()> {
        let track = self.track.as_ref().ok_or(ControllerError::Loading)?;
        if !track.seekable {
            return Err(DecodeError::SeekUnsupported.into());
        }
        if track.duration.is_some_and(|duration| position > duration) {
            return Err(DecodeError::SeekOutOfRange.into());
        }

        if self.eof && self.playback.is_none() {
            // 自然结束后拖动进度只定位。再次播放由 Play 或 Resume 显式触发。
            self.intent = PlayIntent::Paused;
        }
        // 先停止旧设备并丢弃环形缓冲、转换器状态和在途旧 PCM。
        // 保留已消费的位置供 Seeking 状态显示，等定位成功后再切换时钟起点。
        self.release_output();
        self.pending_pcm = None;
        self.eof = false;
        self.seek_target = Some(position);
        Ok(())
    }

    pub(super) async fn next_decoder_update(session: &mut Option<Self>) -> Result<DecoderUpdate> {
        if let Some(job) = session.as_mut().and_then(|session| session.job.as_mut()) {
            // select! 的其他分支先就绪时，只丢弃对 JoinHandle 的借用，任务留给下一轮。
            job.await.map_err(ControllerError::DecoderTask)?
        } else {
            pending().await
        }
    }

    pub(super) fn accept_decoder_update(&mut self, update: DecoderUpdate) -> Result<()> {
        self.job = None;
        let DecoderUpdate { decoder, outcome } = update;
        self.track = Some(TrackInfo {
            duration: decoder.duration(),
            seekable: decoder.is_seekable(),
        });
        self.source_progress = decoder.progress_handle();
        self.decoder = Some(decoder);
        match outcome {
            DecoderOutcome::Pcm(pcm) if self.seek_target.is_none() => {
                self.pending_pcm = pcm?;
                self.eof = self.pending_pcm.is_none();
            }
            DecoderOutcome::Seeked(position, result) if self.seek_target == Some(position) => {
                result?;
                self.position_base = position;
                self.seek_target = None;
            }
            // 定位请求到达前启动的解码，或已被覆盖的定位，可能此时才结束。
            // 回收解码器后直接执行最新的定位，旧结果不会进入输出。
            _ => {}
        }
        Ok(())
    }

    pub(super) fn needs_output_tick(&self) -> bool {
        self.intent == PlayIntent::Playing && self.playback.is_some()
    }

    /// 已下载字节换算出可播放的终点，返回距当前位置的缓冲时长
    fn downloaded_buffered(&self, position: Duration) -> Duration {
        let Some(progress) = self.source_progress.as_ref() else {
            return Duration::ZERO;
        };
        let snapshot = progress.snapshot();
        let (Some(total), Some(duration)) = (
            snapshot.total,
            self.track.as_ref().and_then(|track| track.duration),
        ) else {
            return Duration::ZERO;
        };
        if total == 0 {
            return Duration::ZERO;
        }
        let ratio = (snapshot.downloaded as f64 / total as f64).clamp(0.0, 1.0);
        duration.mul_f64(ratio).saturating_sub(position)
    }

    pub(super) fn advance(
        &mut self,
        options: &PlaybackOptions,
        runtime: &Handle,
        spectrum: &SpectrumHub,
    ) -> Result<()> {
        if let Some(position) = self.seek_target {
            if let Some(mut decoder) = self.decoder.take() {
                self.job = Some(runtime.spawn_blocking(move || {
                    let result = decoder.seek(position);
                    Ok(DecoderUpdate {
                        decoder,
                        outcome: DecoderOutcome::Seeked(position, result),
                    })
                }));
            }
            return Ok(());
        }
        if self.intent != PlayIntent::Playing {
            return Ok(());
        }
        if self.eof {
            if let Some(playback) = &mut self.playback
                && playback.poll_finish()?
            {
                self.release_output();
            }
            return Ok(());
        }

        if let Some(block) = self.pending_pcm.take() {
            if self.playback.is_none() {
                if let Some(timestamp) = block.timestamp {
                    self.position_base = self.position_base.max(timestamp);
                }
                self.playback = Some(Playback::open_for_session(
                    &block.spec,
                    options.clone(),
                    Some((spectrum.clone(), self.id)),
                )?);
            }
            if let Some(playback) = &mut self.playback
                && !playback.try_write(&block)?
            {
                self.pending_pcm = Some(block);
                return Ok(());
            }
        }

        // 环形缓冲有空位才拉取下一块。等待设备或网络时，控制线程仍能接受命令。
        let can_decode = match &mut self.playback {
            Some(playback) => playback.poll_output()?,
            None => true,
        };
        if can_decode && let Some(mut decoder) = self.decoder.take() {
            self.job = Some(runtime.spawn_blocking(move || {
                let pcm = decoder.next_pcm();
                Ok(DecoderUpdate {
                    decoder,
                    outcome: DecoderOutcome::Pcm(pcm),
                })
            }));
        }
        Ok(())
    }

    pub(super) fn update_snapshot(&self, snapshot: &mut PlaybackSnapshot) {
        let progress = self.playback.as_ref().map(Playback::progress);
        snapshot.session_id = Some(self.id);
        snapshot.duration = self.track.as_ref().and_then(|track| track.duration);
        snapshot.seekable = self.track.as_ref().is_some_and(|track| track.seekable);
        snapshot.position = self
            .position_base
            .saturating_add(progress.map_or(Duration::ZERO, |progress| progress.position));
        snapshot.played = self
            .played_before_output
            .saturating_add(progress.map_or(Duration::ZERO, |progress| progress.position));
        if let Some(duration) = snapshot.duration {
            snapshot.position = snapshot.position.min(duration);
        }
        snapshot.buffered = progress
            .map_or(Duration::ZERO, |progress| progress.buffered)
            .max(self.downloaded_buffered(snapshot.position));
        snapshot.output_format = self.playback.as_ref().and_then(Playback::output_format);
        snapshot.state = if self.track.is_none() {
            PlaybackState::Loading
        } else if self.seek_target.is_some() {
            PlaybackState::Seeking
        } else if self.eof && self.playback.is_none() {
            PlaybackState::Ended
        } else {
            match self.intent {
                PlayIntent::Ready => PlaybackState::Ready,
                PlayIntent::Paused => PlaybackState::Paused,
                PlayIntent::Playing => {
                    if !self.eof && progress.is_none_or(|progress| progress.buffering) {
                        PlaybackState::Buffering
                    } else {
                        PlaybackState::Playing
                    }
                }
            }
        };
    }

    fn release_output(&mut self) {
        if let Some(playback) = self.playback.take() {
            let consumed = playback.progress().position;
            self.position_base = self.position_base.saturating_add(consumed);
            self.played_before_output = self.played_before_output.saturating_add(consumed);
        }
    }
}

impl Drop for AudioSession {
    fn drop(&mut self) {
        // abort 可以撤销尚未执行的工作。已经在读 HTTP 的阻塞任务要靠取消令牌关闭
        // 响应体队列或 Range 请求才能唤醒。它的结果也随旧 JoinHandle 一并丢弃。
        self.cancellation.cancel();
        if let Some(job) = self.job.take() {
            job.abort();
        }
    }
}
