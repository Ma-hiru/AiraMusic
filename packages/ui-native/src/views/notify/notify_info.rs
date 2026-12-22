use crate::state::GlobalState;
use gpui::{Context, IntoElement, ParentElement, Render, SharedString, Styled, Window, div, px};

/// 悬停后这一行会被播放控件替换，只渲染说明文字，避免留下不可达的按钮和指针。
pub struct NotifyInfo(SharedString);
impl NotifyInfo {
    pub fn new(artists: Vec<SharedString>, album: SharedString) -> Self {
        let mut text = artists
            .iter()
            .take(2)
            .map(|s| s.as_ref())
            .collect::<Vec<&str>>()
            .join(" / ");
        if artists.len() > 2 {
            text.push_str(&format!(" +{}", artists.len() - 2));
        }
        if !album.trim().is_empty() {
            if !text.is_empty() {
                text.push_str("  ·  ");
            }
            text.push_str(&album);
        }
        Self(text.into())
    }
}
impl Render for NotifyInfo {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .w_full()
            .min_w_0()
            .truncate()
            .text_size(px(12.))
            .line_height(px(16.))
            .text_color(GlobalState::colors(cx).muted)
            .child(self.0.clone())
    }
}
