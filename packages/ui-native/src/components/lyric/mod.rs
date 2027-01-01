mod compact;
mod desktop;
mod hover;
mod layout;
mod motion;
mod scroll;
mod timeline;
mod word;
pub use compact::{HEIGHT, Lyric};

use crate::state::GlobalState;
use gpui::{prelude::*, *};
use std::{
    rc::Rc,
    time::{Duration, Instant},
};
use timeline::{Clock, Timeline};

type Jump = Rc<dyn Fn(i64, u32, &mut App)>;
pub struct ClassicLyric {
    pub width: f32,
    pub height: f32,
    layout_width: f32,
    desktop: Option<(f32, Hsla)>,
    current_only: bool,
    page: desktop::Page,
    rows: Vec<Rc<layout::Line>>,
    timeline: Timeline,
    clock: Clock,
    follow: scroll::Follow,
    wake: Option<(u32, Task<()>)>,
    hover: hover::Highlights,
    interactive: bool,
    immediate: bool,
    jump: Jump,
}

impl ClassicLyric {
    pub fn new(
        win: &mut Window,
        cx: &mut Context<Self>,
        jump: impl Fn(i64, u32, &mut App) + 'static,
    ) -> Self {
        GlobalState::observe_timed_lyrics(cx, |this, cx| {
            this.rows.clear();
            this.page = Default::default();
            this.timeline = Timeline::new(GlobalState::timed_lyrics(cx).0);
            this.follow.reset();
            this.hover = Default::default();
            this.wake = None;
            this.immediate = true;
            cx.notify();
        })
        .detach();
        GlobalState::observe_progress(cx, |this, cx| {
            if GlobalState::progress(cx).immediate {
                this.immediate = true;
                this.follow.reset();
                this.wake = None;
            }
            this.sync(cx);
        })
        .detach();
        GlobalState::observe_playback(cx, |this, cx| this.sync(cx)).detach();
        cx.observe_window_visibility(win, |this, _, _, cx| {
            this.immediate = true;
            this.sync(cx)
        })
        .detach();
        Self {
            width: 200.,
            height: 240.,
            layout_width: 0.,
            desktop: None,
            current_only: false,
            page: Default::default(),
            rows: vec![],
            timeline: Timeline::new(GlobalState::timed_lyrics(cx).0),
            clock: Clock::new(
                GlobalState::progress(cx),
                GlobalState::playback(cx).playing,
                Instant::now(),
            ),
            follow: scroll::Follow::default(),
            wake: None,
            hover: Default::default(),
            interactive: true,
            immediate: true,
            jump: Rc::new(jump),
        }
    }
    fn sync(&mut self, cx: &mut Context<Self>) {
        self.clock.sync(
            GlobalState::progress(cx),
            GlobalState::playback(cx).playing,
            Instant::now(),
        );
        cx.notify();
    }
    fn wheel(&mut self, e: &ScrollEvent, win: &mut Window, cx: &mut Context<Self>) {
        // 桌面跟唱不必预排整首歌。第一次滚轮浏览时才生成连续列表。
        if let Some(style) = self.desktop
            && !self.follow.manual()
        {
            let lines = GlobalState::timed_lyrics(cx).0;
            if lines.is_empty() {
                return;
            }
            if self.rows.is_empty() {
                self.layout_width = (self.width - 20.).max(1.);
                self.rows = layout::layout(lines, self.layout_width, self.height, Some(style), win);
            }
            let now = Instant::now();
            let i = self.page.rows.first().map_or(0, |r| r.index);
            self.follow.position(self.rows[i].center(), now, true);
        }
        let max = self.rows.last().map_or(0., |row| row.center());
        self.follow.scroll(e, max, cx, |this| &mut this.follow);
    }

    // 纯逐行歌词的静止段无需每帧重绘。提前一帧唤醒，换行不必等下一条 IPC 进度。
    fn schedule(&mut self, time: u32, animate: bool, win: &Window, cx: &mut Context<Self>) {
        if !win.is_visible() || !self.clock.running(time) {
            self.wake = None;
            return;
        }
        if animate {
            self.wake = None;
            win.request_animation_frame();
            return;
        }
        let Some(next) = self.timeline.next else {
            self.wake = None;
            return;
        };
        let delay = next.saturating_sub(time).saturating_sub(20);
        if delay == 0 {
            self.wake = None;
            win.request_animation_frame();
        } else if self.wake.as_ref().map(|w| w.0) != Some(next) {
            self.wake = Some((
                next,
                cx.spawn(async move |weak, cx| {
                    cx.background_executor()
                        .timer(Duration::from_millis(delay as u64))
                        .await;
                    let _ = weak.update(cx, |this, cx| {
                        this.wake = None;
                        cx.notify();
                    });
                }),
            ));
        }
    }
    pub fn set_interactive(&mut self, enabled: bool, cx: &mut Context<Self>) {
        if self.interactive == enabled {
            return;
        }
        self.interactive = enabled;
        self.hover = Default::default();
        if !enabled {
            self.follow.reset();
        }
        cx.notify();
    }

    pub fn set_current_only(&mut self, current_only: bool, cx: &mut Context<Self>) {
        if self.current_only != current_only {
            self.current_only = current_only;
            self.follow.reset();
            self.hover = Default::default();
            self.page = Default::default();
            cx.notify();
        }
    }

    pub fn desktop_style(&mut self, size: f32, color: Hsla, cx: &mut Context<Self>) {
        if self.desktop != Some((size, color)) {
            self.desktop = Some((size, color));
            self.page = Default::default();
            self.rows.clear();
            self.immediate = true;
            cx.notify();
        }
    }

    pub fn resize(&mut self, width: f32, height: f32, cx: &mut Context<Self>) {
        if self.desktop.is_some() {
            self.page = Default::default();
            self.rows.clear();
        }
        self.follow.reset();
        self.hover = Default::default();
        self.width = width;
        self.height = height;
        self.immediate = true;
        cx.notify();
    }
}

impl Render for ClassicLyric {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut root = div()
            .id("classic-lyrics")
            .relative()
            .overflow_hidden()
            .w(px(self.width))
            .h(px(self.height))
            .flex_shrink_0()
            .when(self.interactive && !self.current_only, |root| {
                root.on_scroll(cx.listener(Self::wheel))
            });
        let (lines, tips) = GlobalState::timed_lyrics(cx);
        if lines.is_empty() {
            return root
                .flex()
                .items_center()
                .justify_center()
                .text_sm()
                .text_color(self.desktop.map_or(white(), |(_, c)| c))
                .opacity(0.8)
                .child(if tips.is_empty() {
                    "暂无歌词".to_owned()
                } else {
                    tips.to_owned()
                });
        }
        let width = (self.width - 20.).max(1.);
        let now = Instant::now();
        let time = self.clock.ms(now);
        let active = self.timeline.active(lines, time);
        let motion = win.is_visible() && !cx.reduce_motion();
        let immediate = std::mem::take(&mut self.immediate) || !motion;
        let wait = active.iter().copied().find(|&i| lines[i].wait);
        let alpha = wait.map_or(0., |i| {
            if motion {
                motion::wait_opacity(lines[i].start, lines[i].end, time)
            } else {
                1.
            }
        });
        let auto = self.desktop.filter(|_| !self.follow.manual());
        let list;
        let (visible, shift, scrolling) = if let Some((font, color)) = auto {
            let view = desktop::Viewport {
                width,
                height: self.height,
                font,
                current_only: self.current_only,
            };
            self.page.update(&view, lines, active, time, color, win);
            let (shift, moving) = self.page.offset(now, immediate);
            (&self.page.rows, shift, moving)
        } else {
            if self.layout_width != width || self.rows.is_empty() {
                self.rows = layout::layout(lines, width, self.height, self.desktop, win);
                self.layout_width = width;
            }
            let center = if active.is_empty() {
                let anchor = lines.partition_point(|l| l.start <= time).saturating_sub(1);
                self.rows[anchor].center()
            } else {
                layout::focus(&self.rows, lines, active, self.height)
            };
            let (offset, moving) = self.follow.position(center, now, immediate);
            list = layout::visible(&self.rows, lines, width, self.height, offset, wait, alpha);
            (&list, 0., moving)
        };
        if !cfg!(target_os = "macos") && !win.is_window_hovered() {
            self.hover.pointer = None;
        }
        let hovered = self.hover.pointer.and_then(|pointer| {
            visible
                .iter()
                .find(|r| r.hit(pointer, shift))
                .map(|r| r.index)
        });
        let fading = self.hover.update(hovered, now, motion);
        let mut changing = false;
        let track = GlobalState::id(cx);
        for placement in visible {
            let i = placement.index;
            let row = &placement.line;
            let y = placement.y + shift;
            let line = &lines[i];
            let current = active.contains(&i);
            let karaoke = current && !line.credits && line.words.len() > 1;
            changing |= karaoke && time < line.end;
            let inset = (row.height * 0.32).min(20.);
            let edge = (y + inset).min(self.height - y - row.height + inset);
            let opacity = if auto.is_some() {
                if !current {
                    0.54
                } else if line.backing() {
                    0.8
                } else {
                    1.
                }
            } else if current && !self.follow.manual() {
                1.
            } else {
                (edge / 48.).clamp(0.04, 1.) * if current { 1. } else { 0.56 }
            };
            let hover = self.hover.opacity(i, now, motion);
            let opacity = opacity + (1. - opacity) * hover;
            let opacity = if line.wait { opacity * alpha } else { opacity };
            let paint = row.clone();
            let clicked = row.clone();
            let jump = self.jump.clone();
            let at = line.start;
            let height = row.height;
            root = root.child(
                div()
                    .id(("lyric-line", i))
                    .absolute()
                    .left(px(placement.x + 4.))
                    .top(px(y))
                    .w(px(placement.width + 12.))
                    .h(px(height))
                    .rounded(px(6.))
                    .px(px(6.))
                    .opacity(opacity)
                    .bg(white().opacity(0.09 * hover))
                    .when(self.interactive, |row| {
                        row.cursor_pointer().on_click(move |event, _, cx| {
                            if let Some(id) = track.filter(|id| GlobalState::id(cx) == Some(*id)) {
                                let p = event.position() - clicked.origin.get();
                                let target = if current {
                                    clicked.time_at(p.x.as_f32(), p.y.as_f32()).unwrap_or(at)
                                } else {
                                    at
                                };
                                jump(id, target, cx);
                            }
                        })
                    })
                    .child(
                        canvas(
                            |_, _, _| (),
                            move |area, _, win, cx| {
                                paint.origin.set(area.origin);
                                for w in &paint.words {
                                    w.paint(area, time, karaoke, win, cx);
                                }
                            },
                        )
                        .size_full(),
                    ),
            );
        }
        if motion && (scrolling || fading) {
            win.request_animation_frame();
        } else {
            self.schedule(time, (changing || wait.is_some()) && motion, win, cx);
        }
        root.when(self.interactive, |root| root.child(hover::listener(cx)))
    }
}
