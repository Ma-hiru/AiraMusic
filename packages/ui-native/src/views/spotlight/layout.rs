use super::Spotlight;
use crate::{components::player::*, state::GlobalState};
use gpui::{prelude::*, *};

fn drag_area() -> Div {
    crate::libs::panel::drag_handle(div())
        .cursor(CursorStyle::OpenHand)
        .on_mouse_down(MouseButton::Left, |event, w, cx| {
            crate::libs::panel::start_move(event, w, cx);
            // macOS 原生拖动可能在当前鼠标回调中跑完，再读一次最终落点。
            w.on_next_frame(|win, cx| GlobalState::remember_spotlight(cx, win));
        })
}

impl Render for Spotlight {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let colors = GlobalState::colors(cx);
        let count = self.results.len();
        self.surface
            .root(colors.surface)
            .relative()
            .flex()
            .flex_col()
            .px(px(14.))
            .py(px(10.))
            .text_color(colors.text)
            .on_key_down(cx.listener(Self::key))
            .child(
                div()
                    .flex()
                    .items_center()
                    .flex_shrink_0()
                    .h(px(49.))
                    .gap(px(13.))
                    .px(px(10.))
                    .border_b_1()
                    .border_color(colors.outline.opacity(0.32))
                    .child(
                        icon("M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0", false)
                            .size(px(21.))
                            .text_color(GlobalState::accent(cx)),
                    )
                    .child(self.input.clone())
                    .child(
                        div()
                            .id("dismiss")
                            .text_xs()
                            .opacity(0.6)
                            .cursor_pointer()
                            .on_click(|_, w, _| w.remove_window())
                            .child("Esc"),
                    )
                    .child(
                        button("pin")
                            .size(px(26.))
                            .text_color(if self.pinned {
                                colors.accent
                            } else {
                                colors.muted
                            })
                            .child(
                                icon("M15 3l6 6-3 1-5 5-1 4-7-7 4-1 5-5zM9 15l-6 6", self.pinned)
                                    .size(px(16.)),
                            )
                            .on_click(cx.listener(|this, _, win, cx| {
                                this.pinned = !this.pinned;
                                super::window::pin(win, this.pinned);
                                cx.notify();
                            })),
                    ),
            )
            .child(
                drag_area()
                    .flex()
                    .justify_between()
                    .px(px(10.))
                    .py(px(10.))
                    .text_size(px(12.))
                    .text_color(colors.muted)
                    .child(format!("播放列表 ({count})"))
                    .child("↑ ↓ 选择     ↵ 播放     ⇧ ↵ 添加到下一首"),
            )
            .child(
                self.queue_view
                    .clone()
                    .cached(StyleRefinement::default().flex_1().min_h_0().w_full()),
            )
            .child(self.footer(cx))
            .when(self.expanded, |d| d.child(self.lyric.clone()))
            // 复用顶部 10px 内边距和搜索框上方的空白，避开输入框、Esc 和图钉。
            .child(drag_area().absolute().top_0().left_0().right_0().h(px(18.)))
            // Win32 PopUp 与 X11 override-redirect 无系统边框，保留独立的右下角拖动区。
            .when(!cfg!(target_os = "macos"), |d| {
                d.on_mouse_move(cx.listener(Self::resize_move))
                    .on_mouse_up(
                        MouseButton::Left,
                        cx.listener(|this, _, _, _| this.resize_offset = None),
                    )
                    .on_mouse_up_out(
                        MouseButton::Left,
                        cx.listener(|this, _, _, _| this.resize_offset = None),
                    )
                    .child(
                        div()
                            .absolute()
                            .right_0()
                            .bottom_0()
                            .size(px(14.))
                            .cursor(CursorStyle::ResizeUpLeftDownRight)
                            .child(
                                icon("M6 20 20 6M14 20l6-6", false)
                                    .size(px(12.))
                                    .text_color(colors.outline),
                            )
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, e: &MouseDownEvent, win, cx| {
                                    let size = win.bounds().size;
                                    this.resize_offset = Some(point(
                                        size.width - e.position.x,
                                        size.height - e.position.y,
                                    ));
                                    win.prevent_default();
                                    cx.stop_propagation();
                                }),
                            ),
                    )
            })
    }
}

// 波形持续请求下一帧。将队列单独缓存，让动画帧复用已有的行、封面与命中区域。
// 搜索、选中项、封面防抖完成等仍由 Spotlight 通知，滚动和尺寸变化由 GPUI 失效缓存。
pub(super) struct QueueView(WeakEntity<Spotlight>);

impl QueueView {
    pub(super) fn new(owner: Entity<Spotlight>, cx: &mut Context<Self>) -> Self {
        cx.observe(&owner, |_, _, cx| cx.notify()).detach();
        Self(owner.downgrade())
    }
}

impl Render for QueueView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.0
            .update(cx, |owner, cx| owner.queue_panel(cx))
            .unwrap_or_else(|_| div())
    }
}

impl Spotlight {
    fn queue_panel(&self, cx: &Context<Self>) -> Div {
        let colors = GlobalState::colors(cx);
        let count = self.results.len();
        div()
            .size_full()
            .relative()
            .overflow_hidden()
            .when(count > 0, |d| {
                d.child(
                    div().size_full().pr(px(11.)).child(
                        uniform_list(
                            "queue",
                            count,
                            cx.processor(|this, range: std::ops::Range<usize>, _, cx| {
                                let offset = this.scroll.0.borrow().base_handle.offset().y;
                                this.covers.update(
                                    range.clone(),
                                    this.results.len(),
                                    offset,
                                    this.scrollbar.dragging(),
                                    cx,
                                );
                                range.map(|i| this.row(i, cx)).collect::<Vec<_>>()
                            }),
                        )
                        .track_scroll(&self.scroll)
                        .size_full(),
                    ),
                )
                .child(
                    self.scrollbar
                        .render(self.scroll.0.borrow().base_handle.clone(), colors.secondary),
                )
            })
            .when(count == 0, |d| {
                d.flex()
                    .items_center()
                    .justify_center()
                    .opacity(0.6)
                    .text_sm()
                    .child(if self.query.is_empty() {
                        "播放列表为空"
                    } else {
                        "没有匹配的歌曲"
                    })
            })
    }
}
