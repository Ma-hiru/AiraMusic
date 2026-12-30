use crate::libs::scroll_motion::Motion;
use gpui::{prelude::*, *};
use std::time::Instant;

#[derive(Default)]
pub struct SmoothScroll(Option<Motion>);

impl SmoothScroll {
    pub fn reset(&mut self) {
        self.0 = None;
    }

    pub fn moving(&self) -> bool {
        self.0.is_some()
    }

    pub fn scroll(&mut self, handle: &ScrollHandle, event: &ScrollEvent, line: f32, cx: &App) {
        let mut motion = self
            .0
            .take()
            .unwrap_or_else(|| Motion::at(-handle.offset().y.as_f32()));
        motion.wheel(
            event,
            line,
            handle.max_offset().y.as_f32(),
            Instant::now(),
            !cx.reduce_motion(),
        );
        self.0 = Some(motion);
    }

    pub fn advance(&mut self, handle: &ScrollHandle, win: &Window, cx: &App) {
        let Some(motion) = &self.0 else { return };
        let max = handle.max_offset().y.as_f32();
        let (offset, moving) = motion.position(Instant::now());
        let animate = win.is_visible() && !cx.reduce_motion();
        let y = if animate { offset } else { motion.target() };
        handle.set_offset(point(handle.offset().x, px(-y.clamp(0., max))));
        if animate && moving && motion.target() <= max {
            win.request_animation_frame();
        } else {
            self.reset();
        }
    }
}

/// 在 GPUI 列表默认的冒泡滚动之前接管滚轮，其他事件仍由列表和滚动条处理。
pub fn wheel_layer(
    listener: impl Fn(&ScrollEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    canvas(
        |bounds, win, _| win.insert_hitbox(bounds, HitboxBehavior::Normal),
        move |_, hit, win, _| {
            win.on_mouse_event(move |event: &ScrollEvent, phase, win, cx| {
                if phase.capture() && hit.should_handle_scroll(win) {
                    listener(event, win, cx);
                    cx.stop_propagation();
                }
            });
        },
    )
    .absolute()
    .inset_0()
}
