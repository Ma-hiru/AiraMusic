//! Spotlight 与 Radio 使用与 Mini、灵动岛相同的 wave-progress 曲线，绘制和计时全部在 GPUI 侧完成。
//! Timing and geometry adapted from AxionOS WaveformSeekBar.kt (Apache-2.0).
//! Copyright (C) 2025 AxionOS. See NOTICE and LICENSE-APACHE-2.0.

use super::player::{dispatch, time};
use crate::{
    model::player::{PlayerCommand, Progress},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::{
    f64::consts::{PI, TAU},
    time::Instant,
};

#[derive(Clone, Copy)]
struct Transition {
    start: Instant,
    from: f32,
    to: f32,
}
impl Transition {
    fn fixed(value: f32, now: Instant) -> Self {
        Self {
            start: now,
            from: value,
            to: value,
        }
    }

    fn sample(&self, now: Instant) -> f32 {
        let t = (now.duration_since(self.start).as_secs_f32() / 0.5).min(1.);
        self.from + (self.to - self.from) * t
    }

    fn set(&mut self, value: f32, immediate: bool, now: Instant) {
        if immediate {
            *self = Self::fixed(value, now);
        } else if self.to != value {
            *self = Self {
                start: now,
                from: self.sample(now),
                to: value,
            };
        }
    }
}

struct Motion {
    playing: bool,
    changed: Instant,
    phase: f64,
    amplitude: f64,
}
impl Motion {
    fn new(playing: bool, now: Instant) -> Self {
        Self {
            playing,
            changed: now,
            phase: 0.,
            amplitude: 0.,
        }
    }

    fn sample(&self, now: Instant) -> (f64, f64) {
        let elapsed = now.duration_since(self.changed).as_secs_f64();
        let phase = if self.playing {
            (self.phase + elapsed * TAU / 3.5).rem_euclid(TAU)
        } else {
            self.phase
        };
        let t = (elapsed / 0.3).min(1.);
        let ease = 0.5 - (PI * t).cos() * 0.5;
        let target = if self.playing { 1. } else { 0. };
        (phase, self.amplitude + (target - self.amplitude) * ease)
    }

    fn set_playing(&mut self, playing: bool, now: Instant) {
        if self.playing != playing {
            // 快速来回暂停时从当前振幅接着变化，收起过程中固定波峰位置。
            (self.phase, self.amplitude) = self.sample(now);
            self.changed = now;
            self.playing = playing;
        }
    }
}

#[derive(PartialEq, Eq)]
enum Layout {
    Regular,
    Mini,
    Compact,
}

pub struct WaveProgress {
    layout: Layout,
    pub wave: bool,
    motion: Motion,
    track_id: i64,
    duration: f64,
    position: Transition,
    buffer: Transition,
    drag: Option<f32>,
}

impl WaveProgress {
    pub fn new(win: &mut Window, cx: &mut Context<Self>) -> Self {
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_progress(cx, |this, cx| {
            this.sync(GlobalState::progress(cx), Instant::now());
            cx.notify();
        })
        .detach();
        GlobalState::observe_playback(cx, |this, cx| {
            let now = Instant::now();
            this.motion
                .set_playing(GlobalState::playback(cx).playing, now);
            if !this.motion.playing {
                this.sync(GlobalState::progress(cx), now);
            }
            cx.notify();
        })
        .detach();
        cx.observe_window_visibility(win, |_, _, _, cx| cx.notify())
            .detach();
        cx.observe_window_activation(win, |this, win, cx| {
            if !win.is_window_active() && this.drag.take().is_some() {
                cx.notify();
            }
        })
        .detach();
        let now = Instant::now();
        Self::with_state(
            GlobalState::playback(cx).playing,
            GlobalState::progress(cx),
            now,
        )
    }

    pub fn mini(win: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            layout: Layout::Mini,
            ..Self::new(win, cx)
        }
    }
    pub fn compact(win: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            layout: Layout::Compact,
            ..Self::new(win, cx)
        }
    }

    fn with_state(playing: bool, p: &Progress, now: Instant) -> Self {
        let mut bar = Self {
            layout: Layout::Regular,
            wave: true,
            motion: Motion::new(playing, now),
            track_id: 0,
            duration: 0.,
            position: Transition::fixed(0., now),
            buffer: Transition::fixed(0., now),
            drag: None,
        };
        bar.sync(p, now);
        bar
    }

    fn sync(&mut self, p: &Progress, now: Instant) {
        let reset = self.track_id != p.track_id || self.duration <= 0. || p.duration <= 0.;
        if reset {
            self.drag = None;
        }
        self.track_id = p.track_id;
        self.duration = p.duration;
        let immediate = reset || p.immediate || !self.motion.playing;
        self.position.set(p.ratio(), immediate, now);
        let buffered = if p.duration > 0. {
            (p.buffered / p.duration).clamp(0., 1.) as f32
        } else {
            0.
        };
        self.buffer.set(buffered, immediate, now);
    }

    fn listen(bounds: Bounds<Pixels>, hit: Hitbox, win: &mut Window, view: WeakEntity<Self>) {
        let ratio = move |x: Pixels| ((x - bounds.left()) / bounds.size.width).clamp(0., 1.);
        win.set_cursor_style(CursorStyle::PointingHand, &hit);
        let press = view.clone();
        win.on_mouse_event(move |e: &MouseDownEvent, phase, win, cx| {
            if phase.capture() && e.button == MouseButton::Left && hit.is_hovered(win) {
                let _ = press.update(cx, |this, cx| {
                    this.drag = Some(ratio(e.position.x));
                    cx.notify();
                });
                win.prevent_default();
                cx.stop_propagation();
            }
        });
        // 只在本地预览。窗口范围内捕获移动和释放，即使拖出进度条也不会点到列表。
        let drag = view.clone();
        win.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
            if phase.capture() {
                let _ = drag.update(cx, |this, cx| {
                    if this.drag.is_some() {
                        this.drag = (e.pressed_button == Some(MouseButton::Left))
                            .then(|| ratio(e.position.x));
                        cx.notify();
                        cx.stop_propagation();
                    }
                });
            }
        });
        win.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
            if phase.capture() && e.button == MouseButton::Left {
                let _ = view.update(cx, |this, cx| {
                    if this.drag.take().is_none() {
                        return;
                    }
                    let target = ratio(e.position.x);
                    if GlobalState::id(cx) == Some(this.track_id) && this.duration > 0. {
                        this.position = Transition::fixed(target, Instant::now());
                        dispatch(
                            PlayerCommand::Seek {
                                track_id: this.track_id,
                                percent: f64::from(target) * 100.,
                            },
                            cx,
                        );
                    }
                    cx.notify();
                    cx.stop_propagation();
                });
            }
        });
    }
}

impl Render for WaveProgress {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = GlobalState::progress(cx);
        let enabled = self.duration > 0. && GlobalState::id(cx) == Some(self.track_id);
        let now = Instant::now();
        let (phase, amplitude) = self.motion.sample(now);
        let animate = enabled && win.is_visible() && !cx.reduce_motion();
        let ratio = self.drag.unwrap_or_else(|| {
            if animate {
                self.position.sample(now)
            } else {
                self.position.to
            }
        });
        let buffer = if animate {
            self.buffer.sample(now)
        } else {
            self.buffer.to
        };
        let amplitude = if animate && self.wave { amplitude } else { 0. };
        if animate
            && (ratio > 0. || self.position.to > 0.)
            && ((self.wave && self.motion.playing)
                || amplitude > 0.01
                || ratio != self.position.to && self.drag.is_none())
        {
            win.request_animation_frame();
        }
        let colors = GlobalState::colors(cx);
        let foreground = if self.layout == Layout::Regular {
            colors.fill
        } else {
            colors.text
        };
        let view = cx.weak_entity();
        let seconds = self
            .drag
            .map_or(p.seconds, |r| self.duration * f64::from(r));
        div()
            .flex()
            .items_center()
            .gap(px(9.))
            .w_full()
            .h(px(match self.layout {
                Layout::Compact => 16.,
                Layout::Mini => 12.,
                Layout::Regular => 20.,
            }))
            .text_size(px(11.))
            .when(self.layout == Layout::Mini, |d| {
                d.text_size(px(10.)).line_height(px(12.))
            })
            .text_color(colors.muted)
            .when(self.layout != Layout::Compact, |d| {
                d.child(div().min_w(px(28.)).child(time(seconds)))
            })
            .child(
                canvas(
                    |bounds, win, _| win.insert_hitbox(bounds, HitboxBehavior::Normal),
                    move |bounds, hit, win, _| {
                        if bounds.size.width <= px(0.) {
                            return;
                        }
                        paint(
                            win,
                            bounds,
                            foreground,
                            enabled.then_some(ratio),
                            buffer,
                            phase,
                            amplitude,
                        );
                        if enabled {
                            Self::listen(bounds, hit, win, view);
                        }
                    },
                )
                .flex_1()
                .h_full(),
            )
            .when(self.layout != Layout::Compact, |d| {
                d.child(div().min_w(px(28.)).text_right().child(time(self.duration)))
            })
    }
}

fn paint(
    win: &mut Window,
    bounds: Bounds<Pixels>,
    color: Hsla,
    position: Option<f32>,
    buffer: f32,
    phase: f64,
    amplitude: f64,
) {
    // 对齐 Mini 的 12px 画布，命中区仍为 Spotlight 原来的 20px。
    let width = bounds.size.width.as_f32();
    let left = bounds.left().as_f32();
    let center = bounds.center().y.as_f32();
    let at = |x: f32, y: f32| point(px(left + x), px(center + y));
    let ratio = position.unwrap_or_default();
    let end = width * ratio;
    let track = |win: &mut Window, length: f32, opacity: f32| {
        let rect = Bounds::new(at(0., -2.), size(px(length), px(4.)));
        win.paint_quad(fill(rect, color.opacity(opacity)).corner_radii(px(2.)));
    };
    track(win, width, 77. / 255.);
    if buffer > ratio {
        track(win, width * buffer, 0.3);
    }
    if end > 2. && amplitude > 0.01 {
        let segments = wave_progress::compute_wave_segments(
            0.,
            2.,
            end as f64,
            -2.,
            1.,
            phase,
            amplitude / 3.,
        );
        let mut path = PathBuilder::fill();
        path.move_to(at(2., 2.));
        path.curve_to(at(0., 0.), at(0., 2.));
        path.curve_to(at(2., -2.), at(0., -2.));
        // GPUI 的参数顺序为终点、控制点 A、控制点 B，和 Canvas 2D 不同。
        for &[ax, ay, bx, by, x, y] in segments.as_chunks::<6>().0 {
            path.cubic_bezier_to(at(x, y), at(ax, ay), at(bx, by));
        }
        path.line_to(at(end, 2.));
        path.close();
        if let Ok(path) = path.build() {
            win.paint_path(path, color);
        } else {
            track(win, end, 1.);
        }
    } else if end > 0. {
        track(win, end, 1.);
    }
    if position.is_some() {
        let radius = 4.8_f32.min(width / 2.);
        let x = end.clamp(radius, width - radius);
        let diameter = size(px(2. * radius), px(2. * radius));
        for (dy, tint) in [(1.2, black().opacity(60. / 255.)), (0., color)] {
            let rect = Bounds::new(at(x - radius, dy - radius), diameter);
            win.paint_quad(fill(rect, tint).corner_radii(px(radius)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Instant, Motion, PI, Progress, WaveProgress};
    use std::time::Duration;

    #[test]
    fn wave_keeps_phase_during_pause_and_eases_from_current_height() {
        let now = Instant::now();
        let at = |ms| now + Duration::from_millis(ms);
        let mut m = Motion::new(true, now);
        assert_eq!(m.sample(now), (0., 0.));
        assert!((m.sample(at(150)).1 - 0.5).abs() < 1e-6);
        assert_eq!(m.sample(at(3500)), (0., 1.));
        m.set_playing(false, at(4375));
        let (phase, height) = m.sample(at(4525));
        assert!((phase - PI / 2.).abs() < 1e-6 && (height - 0.5).abs() < 1e-6);
        m.set_playing(true, at(4525));
        assert_eq!(m.sample(at(4525)), (phase, height));
        m.set_playing(false, at(4575));
        assert_eq!(m.sample(at(4875)).1, 0.);
    }

    #[test]
    fn interpolates_updates_but_snaps_seeks_and_cancels_drag_on_track_change() {
        let now = Instant::now();
        let mut p = Progress {
            track_id: 7,
            seconds: 25.,
            duration: 100.,
            buffered: 50.,
            immediate: false,
        };
        let mut bar = WaveProgress::with_state(true, &p, now);
        p.seconds = 50.;
        p.buffered = 150.;
        bar.sync(&p, now);
        let next = now + Duration::from_millis(250);
        assert_eq!(bar.position.sample(next), 0.375);
        assert_eq!(bar.buffer.sample(next), 0.75);
        p.immediate = true;
        bar.sync(&p, next);
        assert_eq!(bar.position.sample(next), 0.5);
        bar.drag = Some(0.9);
        p.immediate = false;
        p.seconds = 51.;
        bar.sync(&p, next);
        assert_eq!(bar.drag, Some(0.9));
        p.track_id = 8;
        p.seconds = 0.;
        bar.sync(&p, next);
        assert_eq!(bar.drag, None);
        assert_eq!(bar.position.sample(next), 0.);
        bar.sync(&Progress::default(), next);
        assert_eq!(bar.buffer.sample(next), 0.);
    }
}
