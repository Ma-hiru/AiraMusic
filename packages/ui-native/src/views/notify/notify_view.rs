use super::slide::{Slide, resize_panel};
use super::{DETAILS_HEIGHT, HEADER_HEIGHT};
use crate::libs::{WindowCreator, WindowRole, panel};
use crate::state::GlobalState;
use crate::views::notify::notify_cover::NotifyCover;
use crate::views::notify::notify_info::NotifyInfo;
use crate::views::notify::notify_title::NotifyTitle;
use crate::{
    components::player::*,
    model::{player::PlayerCommand, track::Track},
};
use gpui::{
    App, AppContext, Bounds, Context, Entity, IntoElement, ParentElement, Pixels, Render,
    SharedString, SharedUri, Styled, Task, Window, div, px,
};
use gpui::{Div, prelude::*, white};
use std::rc::Rc;
use std::time::{Duration, Instant};

const DISPLAY_TIME: Duration = Duration::from_secs(4);

// 非整数 DPI 下，客户区取整后可能差一个物理像素。落盘始终使用标准逻辑尺寸，
// 否则下次启动会把本次拖动的坐标当成旧版窗口数据丢弃。
fn collapsed_bounds(mut bounds: Bounds<Pixels>, scale: f32) -> Option<Bounds<Pixels>> {
    let size = WindowCreator::notify_size();
    let matches = |diff: Pixels| diff.as_f32().abs() * scale <= 1.01;
    if !matches(bounds.size.width - size.width) || !matches(bounds.size.height - size.height) {
        return None;
    }
    bounds.size = size;
    Some(bounds)
}

#[derive(Default, Clone, Debug)]
struct NotifyViewData {
    track_id: Option<i64>,
    pic_url: Option<SharedUri>,
    artists: Vec<SharedString>,
    album: SharedString,
    name: SharedString,
    sub_name: SharedString,
}

struct NotifyContent {
    cover: Entity<NotifyCover>,
    title: Entity<NotifyTitle>,
    info: Entity<NotifyInfo>,
}
impl NotifyContent {
    fn new(data: NotifyViewData, cx: &mut App) -> Self {
        let NotifyViewData {
            pic_url,
            artists,
            album,
            name,
            sub_name,
            ..
        } = data;
        Self {
            title: cx.new(|cx| NotifyTitle::new(cx, name, sub_name)),
            info: cx.new(|_| NotifyInfo::new(artists, album)),
            cover: cx.new(|_| NotifyCover::new(pic_url)),
        }
    }
}

pub struct NotifyView {
    track_id: Option<i64>,
    content: NotifyContent,
    bounds: Bounds<Pixels>,
    slide: Option<Rc<Slide>>,
    hovered: bool,
    expanded: bool,
    below: bool,
    progress: Entity<ProgressBar>,
    remaining: Duration,
    deadline: Option<Instant>,
    presentation: Option<Task<()>>,
    leave_timer: Option<Task<()>>,
    position_timer: Option<Task<()>>,
}
impl NotifyView {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let data = Self::get_info(cx);
        let mut view = Self {
            track_id: data.track_id,
            content: NotifyContent::new(data, cx),
            bounds: Bounds::new(
                panel::restore_bounds(window).origin,
                WindowCreator::notify_size(),
            ),
            slide: Slide::new(window, cx, false),
            hovered: false,
            expanded: false,
            below: Self::room_below(window, cx),
            progress: cx.new(ProgressBar::new),
            remaining: DISPLAY_TIME,
            deadline: None,
            presentation: None,
            leave_timer: None,
            position_timer: None,
        };
        GlobalState::observe_track_in(cx, window, |this, window, cx| {
            let data = Self::get_info(cx);
            let changed_song = data.track_id != this.track_id;
            this.track_id = data.track_id;
            this.content = NotifyContent::new(data, cx);
            cx.notify();
            // 同一首歌补全歌手、封面等元数据时只更新内容。
            if changed_song && this.track_id.is_some() {
                this.remaining = DISPLAY_TIME;
                this.present(window, cx);
            }
        })
        .detach();
        GlobalState::observe_playback(cx, |this, cx| {
            if this.hovered {
                cx.notify();
            }
        })
        .detach();
        GlobalState::observe_recent(cx, |this, cx| {
            if this.expanded {
                cx.notify();
            }
        })
        .detach();
        GlobalState::observe_playlist(cx, |this, cx| {
            if this.expanded {
                cx.notify();
            }
        })
        .detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        cx.observe_window_bounds(window, |this, window, cx| {
            this.record_position(window, cx);
        })
        .detach();
        cx.on_release(|this, cx| {
            // 偏好关闭、清空队列等也可能在防抖结束前销毁窗口。
            if this.position_timer.is_some() {
                WindowCreator::record_pos(cx, WindowRole::Notify, this.bounds);
            }
        })
        .detach();
        // Win32 的初始 placement 可能包含非客户区，滑入前先校准实际绘制尺寸。
        #[cfg(target_os = "windows")]
        resize_panel(window, HEADER_HEIGHT, true, cx);
        // 第一次写入发生在开窗之前，不会触发上面的订阅。
        view.present(window, cx);
        view
    }

    fn room_below(window: &Window, cx: &App) -> bool {
        window.display(cx).is_some_and(|display| {
            let area = display.visible_bounds();
            let bounds = window.bounds();
            area.bottom() - bounds.bottom() > bounds.top() - area.top()
        })
    }
    fn record_position(&mut self, window: &Window, cx: &mut Context<Self>) {
        // 仅从收起时的真实落点生成下一次动画轨迹。展开、滑动或隐藏产生的
        // bounds 变化都不能反过来修改落点，否则下一首会从错误的屏幕边缘进入。
        if self.expanded || self.slide.as_ref().is_some_and(|slide| !slide.shown()) {
            return;
        }
        if let Some(bounds) = collapsed_bounds(panel::restore_bounds(window), window.scale_factor())
            && bounds != self.bounds
        {
            self.bounds = bounds;
            let below = Self::room_below(window, cx);
            if self.below != below {
                self.below = below;
                cx.notify();
            }
            // 拖动时只更新内存里的落点和展开方向。替换 Task 会取消上次计时，
            // 停稳后只构建一次新的动画轨迹，并将最终位置写盘。
            self.position_timer = Some(cx.spawn_in(window, async move |this, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(160))
                    .await;
                let _ = cx.update(|window, cx| {
                    let _ = this.update(cx, |this, cx| this.flush_position(window, cx));
                });
            }));
        }
    }
    fn flush_position(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.position_timer.take().is_some() {
            self.slide = Slide::new(window, cx, true);
            WindowCreator::record_pos(cx, WindowRole::Notify, self.bounds);
        }
    }

    fn drag(&mut self, event: &gpui::MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.expanded {
            return;
        }
        panel::start_move(event, window, cx);
        let page = cx.weak_entity();
        window.on_next_frame(move |win, cx| {
            let _ = page.update(cx, |this, cx| this.record_position(win, cx));
        });
    }
    pub(super) fn header_top(&self, window: &Window) -> Pixels {
        // 原生窗口异步变高或变矮时，右上角按钮跟随实际视口中的主卡片。
        if self.below {
            px(0.)
        } else {
            (window.viewport_size().height - px(HEADER_HEIGHT)).max(px(0.))
        }
    }
    pub(super) fn enter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.leave_timer = None;
        self.set_hovered(true, window, cx);
    }
    pub(super) fn leave(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.hovered || self.leave_timer.is_some() {
            return;
        }
        // 展开时系统会重建跟踪区，短暂的离开/进入属于同一次悬停。
        self.leave_timer = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(120))
                .await;
            let _ = cx.update(|window, cx| {
                let _ = this.update(cx, |this, cx| {
                    this.leave_timer = None;
                    #[cfg(any(target_os = "macos", target_os = "windows"))]
                    if super::slide::contains_pointer(window) {
                        return;
                    }
                    this.set_hovered(false, window, cx);
                });
            });
        }));
    }
    fn set_hovered(&mut self, hovered: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.hovered == hovered {
            return;
        }
        self.hovered = hovered;
        if !hovered && self.expanded {
            self.expanded = false;
            resize_panel(window, HEADER_HEIGHT, self.below, cx);
        }
        cx.notify();
        if hovered && let Some(deadline) = self.deadline {
            self.remaining = deadline
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(600));
        }
        self.present(window, cx);
    }

    fn present(&mut self, window: &Window, cx: &mut Context<Self>) {
        // 替换任务会取消旧倒计时或动画。悬停期间滑入照常完成，不启动倒计时。
        self.deadline = None;
        let entrance = self.slide.clone();
        let hovered = self.hovered;
        self.presentation = Some(cx.spawn_in(window, async move |this, cx| {
            if let Some(slide) = entrance {
                slide.animate(true, cx).await;
            }
            if hovered {
                return;
            }
            let Ok(remaining) = this.update(cx, |this, _| {
                this.deadline = Some(Instant::now() + this.remaining);
                this.remaining
            }) else {
                return;
            };
            cx.background_executor().timer(remaining).await;
            let Ok(Ok(exit)) = cx.update(|window, cx| {
                this.update(cx, |this, cx| {
                    this.flush_position(window, cx);
                    this.slide.clone()
                })
            }) else {
                return;
            };
            if let Some(slide) = exit {
                slide.animate(false, cx).await;
            } else {
                // Wayland 等不允许定位顶层窗口的环境，关闭通知窗，下一首再由 MainView 打开。
                let _ = cx.update(|window, _| window.remove_window());
            }
        }));
    }

    fn get_info(cx: &App) -> NotifyViewData {
        let track = GlobalState::track(cx);

        if let Some(track) = track {
            NotifyViewData {
                track_id: Some(track.id),
                pic_url: crate::libs::covers::cover_uri(track.id, &track.album.pic_url),
                artists: track
                    .artists
                    .iter()
                    .filter(|a| !a.name.trim().is_empty())
                    .map(|a| SharedString::from(&a.name))
                    .collect(),
                album: SharedString::from(&track.album.name),
                name: SharedString::from(&track.title),
                sub_name: SharedString::from(
                    &[track.translate_title.as_str(), track.alias_title.as_str()]
                        .into_iter()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && *s != track.title)
                        .collect::<Vec<_>>()
                        .join(" - "),
                ),
            }
        } else {
            Default::default()
        }
    }
}
impl NotifyView {
    fn expand(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.enter(window, cx);
        if !self.expanded {
            self.flush_position(window, cx);
            // 在点击时锁定锚点，收起时沿同一方向复原，避免根据展开后的高度二次判断。
            self.below = Self::room_below(window, cx);
        }
        self.expanded = !self.expanded;
        resize_panel(
            window,
            if self.expanded {
                HEADER_HEIGHT + DETAILS_HEIGHT
            } else {
                HEADER_HEIGHT
            },
            self.below,
            cx,
        );
        cx.notify();
    }
    fn entry(track: &Track, index: usize, cx: &App) -> impl IntoElement {
        // 历史中可能有已移出队列的曲目，最终权限由 renderer 重新查询。
        let disabled = GlobalState::tracks(cx)
            .iter()
            .position(|item| item.id == track.id)
            .is_some_and(|i| GlobalState::playable(cx, i) == Some(false));
        let id = track.id;
        div()
            .id(("recent", index))
            .h(px(43.))
            .px(px(6.))
            .flex()
            .items_center()
            .gap(px(10.))
            .rounded_md()
            .when(!disabled, |s| {
                s.cursor_pointer()
                    .hover(|s| s.bg(white().opacity(0.11)))
                    .on_click(move |_, _, cx| dispatch(PlayerCommand::Play(id), cx))
            })
            .when(disabled, |s| {
                s.opacity(0.38)
                    .cursor(gpui::CursorStyle::OperationNotAllowed)
            })
            .child(cover(track, 31.))
            .child(info(track, cx))
            .when(!disabled, |s| {
                s.child(icon("M7 5l11 7-11 7Z", true).size(px(13.)))
            })
    }
    fn details(&self, cx: &App) -> Div {
        let history = GlobalState::recent(cx);
        let recent: Vec<_> = history
            .iter()
            .filter(|t| Some(t.id) != self.track_id)
            .take(3)
            .collect();
        let next = GlobalState::playback(cx)
            .next_id
            .and_then(|id| GlobalState::tracks(cx).iter().find(|t| t.id == id));
        let label = |s: &'static str| {
            div()
                .h(px(26.))
                .px(px(6.))
                .flex()
                .items_center()
                .text_color(GlobalState::colors(cx).secondary)
                .text_size(px(12.))
                .child(s)
        };
        div()
            .h(px(DETAILS_HEIGHT))
            .flex_shrink_0()
            .flex()
            .flex_col()
            .px(px(9.))
            .pt(px(6.))
            .when(self.below, |d| d.border_t_1())
            .when(!self.below, |d| d.border_b_1())
            .border_color(GlobalState::colors(cx).outline.opacity(0.34))
            .child(label("刚刚听过"))
            .child(
                div()
                    .h(px(129.))
                    .flex()
                    .flex_col()
                    .children(
                        recent
                            .iter()
                            .enumerate()
                            .map(|(i, t)| Self::entry(t, i, cx)),
                    )
                    .when(recent.is_empty(), |d| d.child(label("暂无播放记录"))),
            )
            .child(label("下一首"))
            .children(next.map(|t| Self::entry(t, 3, cx)))
            .when(next.is_none(), |d| d.child(label("已到队尾")))
    }
}
impl Render for NotifyView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // GPUI Win32 收到 WM_MOUSELEAVE / WM_NCMOUSELEAVE 后只会刷新窗口，
        // 最后一次的鼠标坐标仍可能在窗口内。利用这次刷新恢复倒计时，无需轮询。
        #[cfg(target_os = "windows")]
        if !_window.is_window_hovered() {
            self.leave(_window, cx);
        }

        let drag_area = |d: Div| {
            d.when(!self.expanded, |d| {
                panel::drag_handle(d)
                    .cursor(gpui::CursorStyle::OpenHand)
                    .on_mouse_down(gpui::MouseButton::Left, cx.listener(Self::drag))
            })
        };
        let mut body = div()
            .flex_1()
            .min_w_0()
            .overflow_hidden()
            .flex()
            .flex_col()
            .justify_center()
            .gap(px(3.));
        if self.hovered {
            body = body
                .gap(px(0.))
                .child(
                    div()
                        .map(drag_area)
                        .mr(px(55.))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .truncate()
                        .flex_shrink_0()
                        .text_size(px(13.))
                        .line_height(px(20.))
                        .child(
                            GlobalState::track(cx)
                                .map(|t| t.title.clone())
                                .unwrap_or_default(),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .h(px(28.))
                        .w_full()
                        .child(compact_controls(cx))
                        .child(
                            button("expand")
                                .size(px(26.))
                                .child(icon(
                                    if self.expanded != self.below {
                                        "M5 9l7 7 7-7"
                                    } else {
                                        "M5 15l7-7 7 7"
                                    },
                                    false,
                                ))
                                .on_click(cx.listener(|this, _, w, cx| this.expand(w, cx))),
                        ),
                )
                .child(self.progress.clone());
        } else {
            body = body
                .map(drag_area)
                .child(self.content.title.clone())
                .child(self.content.info.clone());
        }
        div()
            .size_full()
            .text_color(GlobalState::colors(cx).text)
            .flex()
            .flex_col()
            .when(!self.below, |d| d.justify_end())
            .when(self.expanded && !self.below, |d| d.child(self.details(cx)))
            .child(
                div()
                    .h(px(HEADER_HEIGHT))
                    .max_h_full()
                    .flex_shrink_0()
                    .pr(px(12.))
                    .flex()
                    .items_center()
                    .child(
                        div()
                            .map(drag_area)
                            .h_full()
                            .pl(px(12.))
                            .pr(px(11.))
                            .flex()
                            .items_center()
                            .flex_shrink_0()
                            .child(self.content.cover.clone()),
                    )
                    .child(body),
            )
            .when(self.expanded && self.below, |d| d.child(self.details(cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    #[test]
    fn drag_keeps_logical_size_despite_dpi_rounding() {
        let origin = point(px(-345.6), px(112.8));
        let saved = Bounds::new(origin, WindowCreator::notify_size());
        let actual = Bounds::new(origin, size(px(336.8), px(79.2)));
        assert_eq!(collapsed_bounds(actual, 1.25), Some(saved));
        assert_eq!(collapsed_bounds(saved, 1.5), Some(saved));
        for height in [72., HEADER_HEIGHT + DETAILS_HEIGHT] {
            let invalid = Bounds::new(origin, size(px(336.), px(height)));
            assert_eq!(collapsed_bounds(invalid, 1.25), None);
        }
    }
}
