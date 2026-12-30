use super::notify;
use crate::components::icon::{Icon, icon};
use crate::{
    components::smooth_scroll::{SmoothScroll, wheel_layer},
    model::radio::{RadioAction, RadioComment},
    state::GlobalState,
};
use gpui::{prelude::*, *};

pub struct Retry;
pub struct Comments {
    session: u32,
    scroll: ScrollHandle,
    wheel: SmoothScroll,
    items: Option<Vec<RadioComment>>,
    failed: bool,
}
impl EventEmitter<Retry> for Comments {}
impl Comments {
    pub fn new(session: u32, cx: &mut Context<Self>) -> Self {
        GlobalState::observe_track(cx, |_, cx| cx.notify()).detach();
        Self {
            session,
            scroll: ScrollHandle::new(),
            wheel: SmoothScroll::default(),
            items: None,
            failed: false,
        }
    }
    pub fn reset(&mut self, cx: &mut Context<Self>) {
        self.scroll = ScrollHandle::new();
        self.wheel.reset();
        self.items = None;
        self.failed = false;
        cx.notify();
    }
    pub fn set(&mut self, items: Vec<RadioComment>, failed: bool, cx: &mut Context<Self>) {
        self.wheel.reset();
        self.items = Some(items);
        self.failed = failed;
        cx.notify();
    }
}

impl Render for Comments {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.wheel.advance(&self.scroll, win, cx);
        let session = self.session;
        let id = GlobalState::id(cx);
        let mut list = div()
            .id("hot-comments")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .px(px(10.))
            .py(px(8.))
            .w_full()
            .text_size(px(11.))
            .line_height(px(17.));
        if self.failed {
            list = list.flex().items_center().justify_center().child(
                div()
                    .id("retry")
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.reset(cx);
                        cx.emit(Retry);
                    }))
                    .child("加载失败，点击重试"),
            );
        } else if let Some(items) = &self.items
            && !items.is_empty()
        {
            for (i, item) in items.iter().enumerate() {
                list = list.child(
                    div()
                        .py(px(10.))
                        .w_full()
                        .when(i > 0, |d| {
                            d.border_t_1().border_color(white().opacity(0.12))
                        })
                        .child(
                            div()
                                .font_weight(FontWeight::MEDIUM)
                                .child(format!("『 {} 』", item.content)),
                        )
                        .child(
                            div()
                                .mt(px(4.))
                                .text_right()
                                .text_size(px(10.))
                                .line_height(px(14.))
                                .opacity(0.86)
                                .child(item.author.clone()),
                        )
                        .child(
                            div()
                                .text_right()
                                .text_size(px(9.))
                                .line_height(px(13.))
                                .opacity(0.76)
                                .child(item.caption.clone()),
                        ),
                );
            }
        } else {
            list = list
                .flex()
                .items_center()
                .justify_center()
                .opacity(0.66)
                .child(if id.is_some() && self.items.is_none() {
                    "正在加载评论…"
                } else {
                    "暂无评论"
                });
        }
        div()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .child(list)
                    .child(wheel_layer(cx.listener(|this, e, _, cx| {
                        this.wheel.scroll(&this.scroll, e, 17., cx);
                        cx.notify();
                    }))),
            )
            .child(
                div()
                    .id("open-comments")
                    .relative()
                    .flex()
                    .gap(px(4.))
                    .items_center()
                    .mt(px(5.))
                    .py(px(3.))
                    .px(px(8.))
                    .rounded_md()
                    .text_size(px(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .when_some(id, |d, id| {
                        d.cursor_pointer()
                            .child(crate::components::feedback::Feedback::overlay(
                                white().opacity(0.1),
                                6.,
                            ))
                            .on_click(move |_, _, cx| {
                                notify(session, Some(id), RadioAction::Comments, cx)
                            })
                    })
                    .child("打开评论区")
                    .child(icon(Icon::ChevronRight, false).size(px(12.))),
            )
    }
}
