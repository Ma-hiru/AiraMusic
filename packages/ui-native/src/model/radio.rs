use super::{binding::ShortcutBinding, lyric::TimedLine};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
pub struct RadioComment {
    pub content: String,
    pub author: String,
    pub caption: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
pub struct RadioMeta {
    pub title: String,
    pub subtitle: String,
    pub quality: String,
    pub mode: RadioMode,
    pub loading: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
#[serde(rename_all = "lowercase")]
pub enum RadioMode {
    #[default]
    Normal,
    Fm,
    Intelligence,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
pub struct RadioSettings {
    pub bindings: Vec<ShortcutBinding>,
    pub fluid: bool,
    pub speed: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[ts(export)]
pub enum RadioData {
    Settings(RadioSettings),
    Meta(RadioMeta),
    Likes(String),
    Lyrics {
        lines: Vec<TimedLine>,
        tips: String,
    },
    Comments {
        items: Vec<RadioComment>,
        failed: bool,
        revision: u32,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[ts(export)]
pub enum RadioAction {
    Opened,
    Failed,
    Closed,
    Comments,
    Dislike,
    EndIntelligence,
    Jump(u32),
    Shortcut(u32),
    Panel { expanded: bool, revision: u32 },
}
