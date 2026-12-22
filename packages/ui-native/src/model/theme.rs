use gpui::Hsla;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

/// 色盘尚未生成时 palette 为空，仍可用 main_color 推导初始配色。
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
pub struct Theme {
    pub main_color: u32,
    pub palette: BTreeMap<String, BTreeMap<String, u32>>,
}

#[derive(Clone, Copy, PartialEq)]
pub struct Colors {
    pub surface: Hsla,
    pub popover: Hsla,
    pub text: Hsla,
    pub muted: Hsla,
    pub outline: Hsla,
    pub selection: Hsla,
    pub hover: Hsla,
    pub accent: Hsla,
    pub secondary: Hsla,
    pub tertiary: Hsla,
    pub fill: Hsla,
    pub ink: Hsla,
    pub fill_hover: Hsla,
    pub fill_active: Hsla,
    pub heart: Hsla,
}
