use super::track::Track;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
pub struct Playback {
    pub playing: bool,
    pub shuffle: bool,
    pub repeat: Repeat,
    pub mode_enabled: bool,
    pub liked: bool,
    pub like_enabled: bool,
    pub next_id: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    #[default]
    Off,
    All,
    One,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
pub struct Progress {
    pub track_id: i64,
    pub seconds: f64,
    pub duration: f64,
    pub buffered: f64,
    pub immediate: bool,
}
impl Progress {
    pub fn ratio(&self) -> f32 {
        if self.duration > 0. {
            (self.seconds / self.duration).clamp(0., 1.) as f32
        } else {
            0.
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct LyricLine {
    pub seconds: f64,
    pub text: String,
    pub translation: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Queue {
    pub revision: String,
    pub tracks: Vec<Track>,
    pub position: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Osd {
    pub text: String,
    pub icon: OsdIcon,
    pub level: Option<f32>,
    pub duration_ms: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub enum OsdIcon {
    Volume,
    Muted,
    Heart,
    Unheart,
    Repeat,
    Shuffle,
    Info,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub enum PlayerCommand {
    Shuffle,
    CycleRepeat,
    Previous,
    Toggle,
    Next,
    Heart(i64),
    Play(i64),
    PlayNext(i64),
    Seek { track_id: i64, percent: f64 },
}
