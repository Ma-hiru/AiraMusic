use crate::libs::scroll_motion::Motion;
use gpui::{Context, ScrollEvent, Task};
use std::time::{Duration, Instant};

pub struct Follow {
    motion: Motion,
    resume: Option<Task<()>>,
}

impl Default for Follow {
    fn default() -> Self {
        Self {
            motion: Motion::at(0.),
            resume: None,
        }
    }
}

impl Follow {
    pub fn manual(&self) -> bool {
        self.resume.is_some()
    }

    pub fn reset(&mut self) {
        self.resume = None;
    }

    pub fn position(&mut self, target: f32, now: Instant, immediate: bool) -> (f32, bool) {
        if !self.manual() {
            if immediate {
                self.motion = Motion::at(target);
            } else {
                self.motion.to(target, 18., now);
            }
        }
        self.motion.position(now)
    }

    pub fn scroll<T: 'static>(
        &mut self,
        event: &ScrollEvent,
        max: f32,
        cx: &mut Context<T>,
        follow: fn(&mut T) -> &mut Self,
    ) {
        let now = Instant::now();
        if !self.manual() {
            // 手动接管时从当前可见位置开始，丢弃尚未走完的跟唱距离。
            self.motion = Motion::at(self.motion.position(now).0);
        }
        if !self.motion.wheel(event, 28., max, now, !cx.reduce_motion()) {
            return;
        }
        self.resume = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(3)).await;
            let _ = weak.update(cx, |this, cx| {
                follow(this).reset();
                cx.notify()
            });
        }));
        cx.notify();
    }
}
