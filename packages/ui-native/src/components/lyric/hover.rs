use super::{ClassicLyric, motion::Hover};
use gpui::{prelude::*, *};
use std::time::Instant;

#[derive(Default)]
pub(super) struct Highlights {
    pub pointer_y: Option<f32>,
    active: Option<usize>,
    fades: Vec<(usize, Hover)>,
}

impl Highlights {
    fn pointer(&mut self, y: Option<f32>, cx: &mut Context<ClassicLyric>) {
        if self.pointer_y != y {
            self.pointer_y = y;
            cx.notify();
        }
    }

    pub fn update(&mut self, index: Option<usize>, now: Instant, animate: bool) -> bool {
        if self.active != index {
            for (i, transition) in &mut self.fades {
                if Some(*i) == self.active || Some(*i) == index {
                    let from = transition.sample(now, animate).0;
                    *transition = Hover::new(from, Some(*i) == index, now);
                }
            }
            if let Some(i) = index
                && !self.fades.iter().any(|(j, _)| *j == i)
            {
                self.fades.push((i, Hover::new(0., true, now)));
            }
            self.active = index;
        }
        let mut changing = false;
        self.fades.retain(|&(i, fade)| {
            let moving = fade.sample(now, animate).1;
            changing |= moving;
            moving || Some(i) == index
        });
        changing
    }

    pub fn opacity(&self, index: usize, now: Instant, animate: bool) -> f32 {
        self.fades
            .iter()
            .find(|(i, _)| *i == index)
            .map_or(0., |(_, fade)| fade.sample(now, animate).0)
    }
}

// 整个视口共用一组鼠标监听。滚动时按当前行位置重新命中；离窗后不使用 GPUI
// 缓存的最后一个窗内坐标，避免下一帧又把已退出的行点亮。
pub(super) fn listener(cx: &Context<ClassicLyric>) -> impl IntoElement {
    let view = cx.weak_entity();
    canvas(
        |_, _, _| (),
        move |bounds, _, win, _| {
            let on_move = view.clone();
            win.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                if phase.capture() {
                    let p = e.position;
                    let y = (bounds.contains(&p)
                        && p.x >= bounds.left() + px(4.)
                        && p.x < bounds.right() - px(4.))
                    .then(|| (p.y - bounds.top()).as_f32());
                    let _ = on_move.update(cx, |this, cx| this.hover.pointer(y, cx));
                }
            });
            win.on_mouse_event(move |_: &MouseExitEvent, phase, _, cx| {
                if phase.capture() {
                    let _ = view.update(cx, |this, cx| this.hover.pointer(None, cx));
                }
            });
        },
    )
    .absolute()
    .inset_0()
}

#[cfg(test)]
mod tests {
    use super::Highlights;
    use std::time::{Duration, Instant};

    #[test]
    fn moving_rows_crossfade_then_clear_on_window_exit() {
        let now = Instant::now();
        let at = |ms| now + Duration::from_millis(ms);
        let mut hover = Highlights::default();
        assert!(hover.update(Some(3), at(0), true));
        assert!(hover.update(Some(4), at(200), true));
        assert!(hover.opacity(3, at(280), true) > 0.);
        assert!(hover.opacity(4, at(280), true) > 0.);
        assert!(hover.update(None, at(280), true));
        assert!(!hover.update(None, at(600), true));
        assert!(hover.fades.is_empty());
    }
}
