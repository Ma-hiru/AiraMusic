use crate::playback::{OutputFormat, PlaybackOptions};
use std::time::Duration;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlaybackState {
    #[default]
    Idle,
    Loading,
    Ready,
    Buffering,
    Playing,
    Paused,
    Seeking,
    Ended,
    Error,
}

/// 引擎的当前状态。订阅者连接、重连或丢失事件时，都可以从快照恢复。
#[derive(Clone, Debug, PartialEq)]
pub struct PlaybackSnapshot {
    /// 最近一次发布的普通事件序号。仅进度变化时保持原值。
    pub sequence: u64,
    pub session_id: Option<u64>,
    pub state: PlaybackState,
    /// 时间位置以设备消费的有效 PCM 为准，叠加首帧时间或最近一次定位的起点。
    pub position: Duration,
    /// 本次会话已消费的 PCM 历时，拖动定位只改媒体位置，不改这项计数。
    pub played: Duration,
    pub duration: Option<Duration>,
    pub seekable: bool,
    /// 已提交输出管线、仍待消费的有效 PCM 时长。
    pub buffered: Duration,
    pub volume: f32,
    /// 用户选定的设备 ID，None 表示使用系统默认设备。
    pub device_id: Option<String>,
    pub output_format: Option<OutputFormat>,
    pub last_error: Option<String>,
}

impl PlaybackSnapshot {
    pub(super) fn idle(options: &PlaybackOptions, sequence: u64) -> Self {
        Self {
            sequence,
            session_id: None,
            state: PlaybackState::Idle,
            position: Duration::ZERO,
            played: Duration::ZERO,
            duration: None,
            seekable: false,
            buffered: Duration::ZERO,
            volume: options.volume,
            device_id: options.device_id.clone(),
            output_format: None,
            last_error: None,
        }
    }
}
