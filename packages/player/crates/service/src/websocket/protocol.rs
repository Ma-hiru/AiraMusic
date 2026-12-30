use crate::player::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 默认只读。播放器控制窗口独占 Controller，频谱窗口使用 Observer。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ClientRole {
    Controller,
    #[default]
    Observer,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct SpectrumOptions {
    pub fft_size: usize,
    pub num_bands: usize,
    pub with_peaks: bool,
    pub fps_limit: u16,
}
impl Default for SpectrumOptions {
    fn default() -> Self {
        Self {
            fft_size: 2048,
            num_bands: 64,
            with_peaks: false,
            fps_limit: 60,
        }
    }
}

/// 每次订阅完整替换该连接的配置。关闭所有二进制通道后释放 PCM 监听。
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct Subscriptions {
    pub state: bool,
    pub events: bool,
    pub spectrum: Option<SpectrumOptions>,
    pub waveform: bool,
    pub pcm: bool,
}
impl Default for Subscriptions {
    fn default() -> Self {
        Self {
            state: true,
            events: true,
            spectrum: None,
            waveform: false,
            pcm: false,
        }
    }
}

#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    Command {
        request_id: String,
        command: AudioCommand,
    },
    Subscribe {
        request_id: String,
        subscriptions: Subscriptions,
    },
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Message {
    Snapshot {
        state: AudioState,
    },
    Change {
        change: AudioChange,
    },
    Reply {
        request_id: String,
        result: AudioResult,
    },
    Subscribed {
        request_id: String,
        subscriptions: Subscriptions,
        format: super::binary::BinaryFormat,
    },
    Error {
        request_id: Option<String>,
        message: String,
    },
}
