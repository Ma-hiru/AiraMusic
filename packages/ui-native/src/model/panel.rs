use super::{binding::ShortcutBinding, lyric::TimedLine};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum PanelKind {
    Mini,
    Lyric,
    Tray,
}

/// Electron 负责把托盘图标坐标换成目标显示器工作区内的相对位置。
#[derive(Debug, Clone, Copy, Deserialize, Serialize, TS)]
pub struct TrayAnchor {
    pub x: f32,
    pub y: f32,
    pub display_x: f32,
    pub display_y: f32,
    pub above: bool,
    /// X11 根窗口可能横跨多个显示器。四条工作区边相对于整个桌面归一化。
    #[ts(optional)]
    pub x11_work_area: Option<[f32; 4]>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, TS)]
pub struct PanelSettings {
    pub bindings: Vec<ShortcutBinding>,
    pub fluid: bool,
    pub speed: f32,
    pub wave: bool,
    pub font_size: u32,
    /// 锁定和自动收起共用此开关，旧版主窗口未发送时默认保留歌曲信息。
    #[ts(optional)]
    pub show_locked_info: Option<bool>,
    #[serde(default)]
    pub current_only: bool,
    pub color: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, TS)]
pub struct MiniState {
    pub tag: String,
    pub fm: bool,
    pub lyrics: bool,
    pub comments: bool,
    pub queue: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, TS)]
pub struct LyricVersions {
    pub roman: bool,
    pub translated: bool,
    pub has_roman: bool,
    pub has_translation: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
pub enum PanelData {
    Settings(PanelSettings),
    Mini(MiniState),
    Lyrics {
        lines: Vec<TimedLine>,
        tips: String,
        versions: LyricVersions,
    },
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, TS)]
pub enum PanelAction {
    Opened,
    Closed,
    Failed,
    ShowMain,
    Focus,
    Queue,
    Comments,
    Desktop,
    Restart,
    Quit,
    Roman,
    Translation,
    Font(u32),
    Color(Option<u32>),
    Jump(u32),
    Shortcut(u32),
}
