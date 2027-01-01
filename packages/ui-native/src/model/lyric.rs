use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 与 UI 的歌词解析器共用毫秒时间轴。注音归属原词，不额外占用播放时间。
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
pub struct TimedWord {
    pub text: String,
    pub note: String,
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
pub struct TimedLine {
    pub start: u32,
    pub end: u32,
    pub words: Vec<TimedWord>,
    pub translations: Vec<String>,
    pub roman: String,
    pub secondary: bool,
    #[serde(default)]
    pub duet: bool,
    pub wait: bool,
    pub credits: bool,
}

impl TimedLine {
    pub fn backing(&self) -> bool {
        self.secondary && !self.duet && !self.wait && !self.credits
    }
}
