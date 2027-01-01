mod input;
mod toolbar;
use super::{Body, Panel, notify, window::drag};
use crate::{
    components::{lyric::ClassicLyric, marquee::Marquee},
    model::panel::{LyricVersions, PanelAction, PanelKind, PanelSettings},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::time::{Duration, Instant};

const MIN_FONT: u32 = 14;
const MAX_FONT: u32 = 72;

pub(super) struct Desktop {
    lyrics: Entity<ClassicLyric>,
    title: Marquee,
    pub versions: LyricVersions,
    pub locked: bool,
    show_compact_info: bool,
    show_unlock: bool,
    controls: bool,
    palette: bool,
    color: Option<u32>,
    font: u32,
    deadline: Instant,
    hide: Option<Task<()>>,
    watch: Option<Task<()>>,
}

fn bottom(win: &Window, cx: &App) -> bool {
    win.display(cx)
        .is_some_and(|d| win.bounds().center().y >= d.visible_bounds().center().y)
}
fn unlock(win: &Window, cx: &App) -> Bounds<Pixels> {
    let size = win.viewport_size();
    Bounds::new(
        point(
            size.width - px(36.),
            if bottom(win, cx) {
                size.height - px(30.)
            } else {
                px(0.)
            },
        ),
        gpui::size(px(36.), px(30.)),
    )
}
impl Desktop {
    pub fn new(session: u32, win: &mut Window, cx: &mut Context<Panel>) -> Self {
        #[cfg(any(target_os = "linux", target_os = "freebsd"))]
        cx.observe_window_bounds(win, |panel, win, cx| {
            // 系统调整窗口或缩放后，输入区域必须与重新布局的按钮同步。
            if let Body::Lyric(d) = &mut panel.body
                && d.locked
            {
                if let Err(err) = input::apply(win, Some(unlock(win, cx))) {
                    tracing::warn!("lyric input: {err}");
                }
                d.sync_watch(win, cx);
            }
        })
        .detach();
        cx.observe_window_visibility(win, |panel, _, win, cx| {
            if let Body::Lyric(d) = &mut panel.body
                && d.locked
            {
                d.sync_watch(win, cx);
            }
        })
        .detach();
        let lyrics = cx.new(|cx| {
            ClassicLyric::new(win, cx, move |id, time, cx| {
                notify(
                    PanelKind::Lyric,
                    session,
                    Some(id),
                    PanelAction::Jump(time),
                    cx,
                )
            })
        });
        GlobalState::observe_progress(cx, |this, cx| {
            if let Body::Lyric(d) = &this.body
                && d.controls
            {
                cx.notify();
            }
        })
        .detach();
        let mut view = Self {
            lyrics,
            title: Marquee::new("lyric-title", 14., true).fitted(),
            versions: Default::default(),
            locked: false,
            show_compact_info: true,
            show_unlock: false,
            controls: true,
            palette: false,
            color: None,
            font: 16,
            deadline: Instant::now(),
            hide: None,
            watch: None,
        };
        view.show(cx);
        view
    }
    pub fn configure(&mut self, settings: &PanelSettings, cx: &mut Context<Panel>) {
        // 暂停播放时没有下一帧进度通知，必须在父窗口渲染前让歌词缓存失效。
        self.lyrics.update(cx, |lyrics, cx| {
            lyrics.set_current_only(settings.current_only, cx)
        });
        self.show_compact_info = settings.show_locked_info.unwrap_or(true);
        self.color = settings.color;
        self.font = settings.font_size.clamp(MIN_FONT, MAX_FONT);
    }
    fn show(&mut self, cx: &mut Context<Panel>) {
        if self.locked {
            return;
        }
        if !self.controls {
            self.controls = true;
            cx.notify();
        }
        if self.palette {
            self.hide = None;
            return;
        }
        // 连续移动时只续期，不要在每次鼠标事件中创建任务。
        self.deadline = Instant::now() + Duration::from_millis(2500);
        if self.hide.is_some() {
            return;
        }
        let mut until = self.deadline;
        self.hide = Some(cx.spawn(async move |weak, cx| {
            loop {
                cx.background_executor()
                    .timer(until.saturating_duration_since(Instant::now()))
                    .await;
                let Ok(Some(next)) = weak.update(cx, |this, cx| {
                    let Body::Lyric(d) = &mut this.body else {
                        return None;
                    };
                    if d.deadline > Instant::now() {
                        return Some(d.deadline);
                    }
                    d.controls = false;
                    d.hide = None;
                    cx.notify();
                    None
                }) else {
                    break;
                };
                until = next;
            }
        }));
    }
    fn set_palette(&mut self, visible: bool, cx: &mut Context<Panel>) {
        self.palette = visible;
        self.show(cx);
        cx.notify();
    }
    fn toggle(&mut self, win: &mut Window, cx: &mut Context<Panel>) {
        // 系统拒绝修改输入区域时保持原状，避免界面已解锁而窗口仍然穿透。
        #[cfg(any(target_os = "linux", target_os = "freebsd"))]
        if let Err(err) = input::apply(win, (!self.locked).then(|| unlock(win, cx))) {
            tracing::warn!("lyric input: {err}");
            return;
        }
        self.locked = !self.locked;
        self.show_unlock = false;
        self.palette = false;
        self.controls = false;
        self.hide = None;
        self.sync_watch(win, cx);
        if !self.locked {
            self.show(cx);
        }
        cx.notify();
    }

    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    fn sync_watch(&mut self, win: &Window, cx: &mut Context<Panel>) {
        self.watch = None;
        self.show_unlock = false;
        if self.locked && win.is_visible() {
            self.watch = input::watch(win, cx);
        }
        cx.notify();
    }

    // 穿透窗口收不到鼠标移动。仅在可见且锁定时读取系统指针，失焦后仍需允许解锁。
    // GPUI 的 Task 由窗口持有，隐藏或解锁时丢弃任务即可取消下一次唤醒。
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn sync_watch(&mut self, win: &mut Window, cx: &mut Context<Panel>) {
        self.watch = None;
        self.show_unlock = false;
        if !self.locked {
            input::apply(win, None);
            return;
        }
        if !win.is_visible() {
            return;
        }
        self.show_unlock = input::apply(win, Some(unlock(win, cx)));
        cx.notify();
        self.watch = Some(cx.spawn_in(win, async move |weak, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_millis(55))
                    .await;
                let Ok(inside) = cx.update(|win, cx| input::apply(win, Some(unlock(win, cx))))
                else {
                    break;
                };
                if weak
                    .update(cx, |this, cx| {
                        if let Body::Lyric(d) = &mut this.body
                            && d.show_unlock != inside
                        {
                            d.show_unlock = inside;
                            cx.notify();
                        }
                    })
                    .is_err()
                {
                    break;
                }
            }
        }));
    }
    pub fn layout(
        &mut self,
        session: u32,
        resizing: bool,
        win: &mut Window,
        cx: &mut Context<Panel>,
    ) -> Div {
        let sz = win.viewport_size();
        let below = bottom(win, cx);
        let tint = self
            .color
            .map_or(GlobalState::accent(cx), |v| rgb(v).into());
        let w = sz.width.as_f32();
        let h = (sz.height.as_f32() - 28.).max(1.);
        // 拖动手柄时只移动裁剪区里的旧排版。松手后 Panel::resize_end 会通知重绘，
        // 届时按最终宽高重新折行并缩放。系统直接调整窗口大小仍立即生效。
        let (layout_w, layout_h) = self.lyrics.update(cx, |l, cx| {
            if !resizing && (l.width != w || l.height != h) {
                l.resize(w, h, cx);
            }
            l.set_interactive(!self.locked && !self.palette && !resizing, cx);
            l.desktop_style(self.font as f32, tint, cx);
            (l.width, l.height)
        });
        let mut root = div()
            .relative()
            .size_full()
            .rounded_md()
            .overflow_hidden()
            // AppKit 会把完全透明的像素当成窗外，空白处也要能唤出工具栏。
            .when(!self.locked, |d| {
                d.bg(black().opacity(if self.controls { 0.26 } else { 0.004 }))
            })
            .on_mouse_move(cx.listener(|this, _, _, cx| {
                if let Body::Lyric(d) = &mut this.body {
                    d.show(cx)
                }
            }))
            .child(
                div()
                    .absolute()
                    .left_0()
                    .top(px(if below { 0. } else { 28. }))
                    .w_full()
                    .h(px(h))
                    .overflow_hidden()
                    .child(
                        self.lyrics.clone().cached(
                            StyleRefinement::default()
                                .absolute()
                                .left(px((w - layout_w) * 0.5))
                                .top(px((h - layout_h) * 0.5))
                                .w(px(layout_w))
                                .h(px(layout_h)),
                        ),
                    ),
            );
        // 与原工具栏使用同一个预留区域，不改变歌词布局和锁定时的系统输入区域。
        let bar = div()
            .absolute()
            .w_full()
            .when(below, |d| d.bottom_0())
            .when(!below, |d| d.top_0());
        // 锁定和无操作超时都会收起控件，歌曲信息沿用工具栏的位置。只有锁定时需要解锁热区。
        if self.controls {
            if self.palette {
                // 选色时冻结自动隐藏。点面板外只收起色板，不能同时触发歌词跳转。
                root = root.child(
                    div()
                        .id("dismiss-palette")
                        .absolute()
                        .top(px(if below { 0. } else { 28. }))
                        .w_full()
                        .h(px(h))
                        .occlude()
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            if let Body::Lyric(d) = &mut this.body {
                                d.set_palette(false, cx)
                            }
                        })),
                );
            }
            root = root.child(bar.child(self.toolbar(session, win, cx)));
            if self.palette {
                root = root.child(self.palette(session, below, cx));
            }
        } else if self.show_compact_info && GlobalState::track(cx).is_some() {
            root = root.child(bar.child(self.compact_info(win, cx)));
        }
        if self.locked {
            let area = unlock(win, cx);
            let zone = div()
                .id("unlock-zone")
                .absolute()
                .left(area.left())
                .top(area.top())
                .size(area.size.width)
                .h(area.size.height)
                .flex()
                .items_center()
                .justify_center()
                .bg(black().opacity(0.004));
            #[cfg(any(target_os = "linux", target_os = "freebsd"))]
            {
                // 直接挂载可点击的按钮，命中区域和系统保留区域完全相同。
                // Wayland 无全局指针坐标，常驻半透明入口，不依赖穿透区的移动事件。
                let opacity = if self.show_unlock {
                    1.
                } else if self.watch.is_none() {
                    0.5
                } else {
                    0.
                };
                root = root.child(
                    zone.child(
                        self.lock(cx)
                            .size_full()
                            .text_color(white())
                            .bg(black().opacity(0.38))
                            .opacity(opacity)
                            .hover(|s| s.opacity(1.)),
                    ),
                );
            }
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                root = root.child(zone.when(self.show_unlock, |zone| {
                    zone.child(self.lock(cx).bg(black().opacity(0.38)))
                }));
            }
        }
        root
    }
}
