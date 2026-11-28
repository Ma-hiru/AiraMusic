use playlist::{History, InsertPosition, Queue, QueueItem, RepeatMode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const VERSION: u32 = 1;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClientMessage {
    Hello {
        token: String,
        version: u32,
    },
    Command {
        request_id: String,
        command: Command,
    },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Normal,
    Fm,
    Intelligence,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub enum Quality {
    #[serde(rename = "128K")]
    Standard,
    #[serde(rename = "192K")]
    Higher,
    #[default]
    #[serde(rename = "320K")]
    Exhigh,
    #[serde(rename = "SQ")]
    Lossless,
    #[serde(rename = "Hi-Res")]
    Hires,
}

impl Quality {
    pub fn label(self) -> &'static str {
        match self {
            Self::Standard => "128K",
            Self::Higher => "192K",
            Self::Exhigh => "320K",
            Self::Lossless => "SQ",
            Self::Hires => "Hi-Res",
        }
    }

    pub fn level(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Higher => "higher",
            Self::Exhigh => "exhigh",
            Self::Lossless => "lossless",
            Self::Hires => "hires",
        }
    }

    pub fn from_level(level: &str) -> Option<Self> {
        [
            Self::Standard,
            Self::Higher,
            Self::Exhigh,
            Self::Lossless,
            Self::Hires,
        ]
        .into_iter()
        .find(|quality| quality.level() == level)
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub user_id: u64,
    pub cookie: Option<String>,
    #[serde(default)]
    pub vip: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Command {
    Play,
    Pause,
    Stop,
    Toggle,
    Next,
    Previous,
    Seek {
        position_ms: u64,
        session_id: Option<u64>,
        #[serde(default)]
        play: bool,
    },
    Volume {
        volume: f32,
    },
    VolumeStep {
        delta: f32,
    },
    MuteToggle,
    Mute {
        muted: bool,
    },
    OutputDevice {
        device_id: Option<String>,
    },
    Devices,
    QueueReplace {
        entries: Vec<QueueItem>,
        track_id: Option<u64>,
        mark_id: Option<String>,
        #[serde(default = "yes")]
        play: bool,
    },
    QueueSelect {
        track_id: u64,
        #[serde(default = "yes")]
        play: bool,
    },
    QueueAdd {
        entry: QueueItem,
        position: InsertPosition,
        #[serde(default)]
        play: bool,
    },
    QueueAddList {
        entries: Vec<QueueItem>,
    },
    QueueRemove {
        track_id: u64,
    },
    QueueClear,
    Repeat {
        mode: RepeatMode,
    },
    RepeatCycle,
    Shuffle {
        enabled: bool,
    },
    ShuffleToggle,
    Mode {
        mode: Mode,
        playlist_id: Option<u64>,
    },
    FmDislike,
    HistoryRemove {
        track_id: u64,
    },
    HistoryClear,
    Account {
        account: Account,
    },
    Quality {
        preference: Quality,
    },
    ImportLegacy {
        queue: Queue,
        history: History,
        position_ms: u64,
        volume: f32,
    },
    Spectrum {
        fps: u32,
    },
    Lyrics {
        track_id: u64,
        lyric: Box<Value>,
        #[serde(default)]
        replace: bool,
    },
    Palette {
        url: String,
        max_dimension: Option<u32>,
    },
}

fn yes() -> bool {
    true
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Reply {
    Ack {
        request_id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
}
