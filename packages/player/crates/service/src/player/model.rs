use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum AudioStatus {
    #[default]
    Idle,
    Loading,
    Playing,
    Paused,
    Waiting,
    Ended,
    Error,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AudioOutput {
    #[default]
    System,
    Device(String),
    Null,
}

impl From<AudioOutput> for mpv::MpvPlayerOutput {
    fn from(value: AudioOutput) -> Self {
        match value {
            AudioOutput::System => Self::System,
            AudioOutput::Null => Self::Null,
            AudioOutput::Device(id) => Self::Device(id),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct OutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// 时间均为秒，buffered 为当前连续缓冲区的结束位置。URI 可能带有签名或本地访问凭据，不能回传。
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AudioState {
    pub revision: u64,
    pub load_id: Option<String>,
    pub status: AudioStatus,
    pub current_time: f64,
    pub duration: f64,
    pub buffered: f64,
    pub volume: f32,
    pub muted: bool,
    pub paused: bool,
    pub seeking: bool,
    pub speed: f64,
    pub output: AudioOutput,
    pub error: Option<String>,
}
impl AudioState {
    pub(super) fn new(output: AudioOutput) -> Self {
        Self {
            revision: 0,
            load_id: None,
            status: AudioStatus::Idle,
            current_time: 0.,
            duration: 0.,
            buffered: 0.,
            volume: 1.,
            muted: false,
            paused: true,
            seeking: false,
            speed: 1.,
            output,
            error: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum AudioEvent {
    LoadStart,
    LoadedMetadata,
    LoadedData,
    CanPlay,
    Play,
    Playing,
    Pause,
    Ended,
    Waiting,
    Seeking,
    Seeked,
    TimeUpdate,
    DurationChange,
    VolumeChange,
    RateChange,
    Progress,
    OutputChange,
    Emptied,
    Error,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct AudioChange {
    pub state: AudioState,
    pub events: Vec<AudioEvent>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "method",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AudioCommand {
    Load {
        load_id: String,
        uri: String,
        autoplay: bool,
        #[serde(default)]
        start_time: f64,
    },
    Play,
    Pause,
    Stop,
    Seek {
        seconds: f64,
    },
    SetVolume {
        volume: f32,
    },
    SetMuted {
        muted: bool,
    },
    SetSpeed {
        speed: f64,
    },
    SetOutput {
        output: AudioOutput,
    },
    GetOutputDevices,
    GetState,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum AudioResult {
    State(AudioState),
    Devices(Vec<OutputDevice>),
}
