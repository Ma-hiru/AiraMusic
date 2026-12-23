use super::slide::{Slide, resize_panel};
use crate::libs::{WindowCreator, WindowRole};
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
            bounds: window.bounds(),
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
        let bounds = window.bounds();
        if bounds.size.height == px(80.) && bounds != self.bounds {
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
        crate::libs::panel::start_move(event, window, cx);
        let page = cx.weak_entity();
        window.on_next_frame(move |win, cx| {
            let _ = page.update(cx, |this, cx| this.record_position(win, cx));
        });
    }
    pub(super) fn expanded_below(&self) -> bool {
        self.expanded && self.below
    }
    pub(super) fn enter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.leave_timer = None;
        self.set_hovered(true, window, cx);
    }
    pub(super) fn leave(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.hovered {
            return;
        }
        // 展开时系统会重建跟踪区，短暂的离开/进入属于同一次悬停。
        self.leave_timer = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(120))
                .await;
            let _ = cx.update(|window, cx| {
                #[cfg(target_os = "macos")]
                if super::slide::contains_pointer(window) {
                    return;
                }
                let _ = this.update(cx, |this, cx| this.set_hovered(false, window, cx));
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
            resize_panel(window, 80., self.below, cx);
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
            if self.expanded { 322. } else { 80. },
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
            .h(px(242.))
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
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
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
                        .when(!self.expanded, |d| {
                            d.cursor(gpui::CursorStyle::OpenHand)
                                .on_mouse_down(gpui::MouseButton::Left, cx.listener(Self::drag))
                        })
                        .pr(px(55.))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .truncate()
                        .text_size(px(13.))
                        .line_height(px(19.))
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
                    .h(px(80.))
                    .flex_shrink_0()
                    .px(px(12.))
                    .flex()
                    .gap(px(11.))
                    .items_center()
                    .child(
                        div()
                            .flex_shrink_0()
                            .when(!self.expanded, |d| {
                                d.map(crate::libs::panel::drag_handle)
                                    .cursor(gpui::CursorStyle::OpenHand)
                                    .on_mouse_down(gpui::MouseButton::Left, cx.listener(Self::drag))
                            })
                            .child(self.content.cover.clone()),
                    )
                    .child(body),
            )
            .when(self.expanded_below(), |d| d.child(self.details(cx)))
    }
}
