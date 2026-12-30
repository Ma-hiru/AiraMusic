use gpui::{prelude::*, *};
use std::time::Instant;

/// 作为按钮的第一层，保留外层的命中区域。指针离开和按下时都从当前颜色过渡。
#[derive(IntoElement)]
pub struct Feedback {
    colors: [Hsla; 3],
    radius: f32,
}
impl Feedback {
    pub fn overlay(color: Hsla, radius: f32) -> Self {
        let active = Hsla {
            a: (color.a * 1.65).min(1.),
            ..color
        };
        Self::new([color.opacity(0.), color, active], radius)
    }
    pub fn new(colors: [Hsla; 3], radius: f32) -> Self {
        Self { colors, radius }
    }

    fn tint(&self, value: f32) -> Hsla {
        let i = usize::from(value > 1.);
        let [from, to] = [self.colors[i], self.colors[i + 1]];
        let t = (value - i as f32).clamp(0., 1.);
        let rgb = from.blend(Hsla { a: t, ..to });
        Hsla {
            a: from.a + (to.a - from.a) * t,
            ..rgb
        }
    }
}
#[derive(Default, Clone, Copy)]
struct State {
    hover: bool,
    pressed: bool,
    start: Option<Instant>,
    from: f32,
}

impl State {
    fn target(self) -> f32 {
        if !self.hover {
            0.
        } else if self.pressed {
            2.
        } else {
            1.
        }
    }
    fn sample(self, now: Instant) -> (f32, bool) {
        let Some(start) = self.start else {
            return (self.target(), false);
        };
        let t = now.saturating_duration_since(start).as_secs_f32()
            / if self.pressed { 0.10 } else { 0.30 };
        if t >= 1. {
            return (self.target(), false);
        }
        let eased = t * t * (3. - 2. * t);
        (self.from + (self.target() - self.from) * eased, true)
    }
    fn set(&mut self, hover: bool, pressed: bool, cx: &mut Context<Self>) {
        if (self.hover, self.pressed) == (hover, pressed) {
            return;
        }
        let now = Instant::now();
        self.from = self.sample(now).0;
        self.start = Some(now);
        self.hover = hover;
        self.pressed = pressed;
        cx.notify();
    }
}
impl RenderOnce for Feedback {
    fn render(self, win: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = win.use_state(cx, |_, _| State::default());
        let current = *state.read(cx);
        let (alpha, moving) = if cx.reduce_motion() {
            (current.target(), false)
        } else {
            current.sample(Instant::now())
        };
        if moving && win.is_visible() {
            win.request_animation_frame();
        }
        let hover = state.clone();
        let down = state.clone();
        div()
            .id("button-feedback")
            .absolute()
            .inset_0()
            .rounded(px(self.radius))
            .bg(self.tint(alpha))
            .on_hover(move |inside, _, cx| hover.update(cx, |s, cx| s.set(*inside, false, cx)))
            .on_mouse_down(MouseButton::Left, move |_, _, cx| {
                down.update(cx, |s, cx| s.set(true, true, cx))
            })
            .on_mouse_up(MouseButton::Left, move |_, _, cx| {
                state.update(cx, |s, cx| s.set(true, false, cx))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::{Feedback, white};
    #[test]
    fn pressed_overlay_has_a_distinct_tint() {
        let layer = Feedback::overlay(white().opacity(0.14), 6.);
        assert_eq!(layer.tint(0.).a, 0.);
        assert_eq!(layer.tint(1.).a, 0.14);
        assert!(layer.tint(2.).a > layer.tint(1.).a);
    }
}
