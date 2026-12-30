use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Radio 和辅助面板共用的本地快捷键，顺序与渲染进程发出的操作列表一致。
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize, TS)]
#[ts(export)]
pub struct ShortcutBinding {
    pub key: String,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
}
