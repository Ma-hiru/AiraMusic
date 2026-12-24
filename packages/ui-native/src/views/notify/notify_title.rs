use super::layout::ACTION_WIDTH;
use gpui::{
    Context, FontWeight, IntoElement, ParentElement, Render, SharedString, Styled, Window, div, px,
};

pub struct NotifyTitle {
    title: SharedString,
    sub_title: SharedString,
}
impl NotifyTitle {
    pub fn new(_cx: &mut Context<Self>, title: SharedString, sub_title: SharedString) -> Self {
        Self { title, sub_title }
    }
}
impl Render for NotifyTitle {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let mut title = div()
            .w_full()
            .min_w_0()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(
                div().w_full().pr(px(ACTION_WIDTH + 6.)).child(
                    div()
                        .w_full()
                        .text_size(px(15.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .line_height(px(22.))
                        .truncate()
                        .child(self.title.clone()),
                ),
            );
        if !self.sub_title.is_empty() {
            title = title.child(
                div()
                    .w_full()
                    .text_size(px(12.))
                    .line_height(px(16.))
                    .truncate()
                    .opacity(0.74)
                    .child(self.sub_title.clone()),
            );
        }
        title
    }
}
