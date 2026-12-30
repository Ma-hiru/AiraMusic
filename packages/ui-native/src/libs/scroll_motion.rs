use gpui::{ScrollEvent, ScrollSource, px};
use std::time::Instant;

struct Sample {
    position: f32,
    velocity: f32,
}

/// 用绝对时间求临界阻尼的位移和速度，不依赖刷新率或上一帧的间隔。
pub struct Motion {
    start: Instant,
    from: Sample,
    target: f32,
    rate: f32,
}

impl Motion {
    pub fn at(position: f32) -> Self {
        Self {
            start: Instant::now(),
            from: Sample {
                position,
                velocity: 0.,
            },
            target: position,
            rate: 1.,
        }
    }

    fn sample(&self, now: Instant) -> Sample {
        let t = now.saturating_duration_since(self.start).as_secs_f32();
        let d = self.from.position - self.target;
        let k = self.from.velocity + self.rate * d;
        let decay = (-self.rate * t).exp();
        let offset = (d + k * t) * decay;
        let velocity = (self.from.velocity - self.rate * k * t) * decay;
        if offset.abs() < 0.1 && velocity.abs() < 3. {
            Sample {
                position: self.target,
                velocity: 0.,
            }
        } else {
            Sample {
                position: self.target + offset,
                velocity,
            }
        }
    }

    pub fn position(&self, now: Instant) -> (f32, bool) {
        let value = self.sample(now).position;
        (value, value != self.target)
    }

    pub fn to(&mut self, target: f32, rate: f32, now: Instant) {
        if target == self.target {
            return;
        }
        let mut from = self.sample(now);
        // 连续换行沿用当前速度。折返时立刻刹车，近距离收尾也不越过目标。
        let limit = (target - from.position) * rate;
        from.velocity = from.velocity.clamp(limit.min(0.), limit.max(0.));
        *self = Self {
            start: now,
            from,
            target,
            rate,
        };
    }

    pub fn target(&self) -> f32 {
        self.target
    }

    pub fn wheel(
        &mut self,
        event: &ScrollEvent,
        line: f32,
        max: f32,
        now: Instant,
        animate: bool,
    ) -> bool {
        let delta = -event.delta.pixel_delta(px(line)).y.as_f32();
        if delta == 0. || !delta.is_finite() || max <= 0. {
            return false;
        }
        let current = self.sample(now).position;
        // 同向的滚轮刻度累加到目的地，反向时从屏幕上的位置立即回滚。
        let base = if (self.target - current) * delta < 0. {
            current
        } else {
            self.target
        };
        let target = (base + delta).clamp(0., max);
        if !animate || event.source == ScrollSource::Touch {
            *self = Self::at(target);
        } else {
            self.to(target, if event.delta.precise() { 86. } else { 32. }, now);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::Motion;
    use gpui::{ScrollDelta, ScrollEvent, ScrollSource, point, px};
    use std::time::{Duration, Instant};

    fn lines(y: f32) -> ScrollEvent {
        ScrollEvent {
            delta: ScrollDelta::Lines(point(0., y)),
            ..Default::default()
        }
    }

    #[test]
    fn rapid_retarget_preserves_position_and_velocity_and_settles() {
        let now = Instant::now();
        let mut scroll = Motion::at(0.);
        scroll.to(72., 18., now);
        let next = now + Duration::from_millis(95);
        let before = scroll.sample(next);
        assert!(before.velocity > 0.);
        scroll.to(144., 18., next);
        let after = scroll.sample(next);
        assert!((before.position - after.position).abs() < 0.001);
        assert!((before.velocity - after.velocity).abs() < 0.001);
        let mut last = before.position;
        for step in 1..=60 {
            let frame = next + Duration::from_millis(step * 10);
            scroll.to(144., 18., frame);
            let (value, _) = scroll.position(frame);
            assert!((last..=144.).contains(&value));
            last = value;
        }
        assert_eq!(
            scroll.position(next + Duration::from_millis(600)),
            (144., false)
        );
    }

    #[test]
    fn wheel_accumulates_and_reverses_from_the_visible_position() {
        let now = Instant::now();
        let mut scroll = Motion::at(100.);
        for _ in 0..3 {
            scroll.wheel(&lines(-1.), 20., 200., now, true);
        }
        assert_eq!(scroll.target, 160.);
        let next = now + Duration::from_millis(32);
        let (visible, moving) = scroll.position(next);
        assert!(moving && visible > 100. && visible < 160.);
        scroll.wheel(&lines(1.), 20., 200., next, true);
        assert_eq!(scroll.target, visible - 20.);
        assert!(scroll.position(next + Duration::from_millis(10)).0 < visible);
        scroll.wheel(&lines(30.), 20., 200., next, true);
        assert_eq!(scroll.target, 0.);
        scroll.wheel(&lines(-30.), 20., 200., next, true);
        assert_eq!(scroll.target, 200.);
    }

    #[test]
    fn touch_and_reduced_motion_apply_once_without_inertia() {
        let now = Instant::now();
        let mut scroll = Motion::at(0.);
        scroll.wheel(&lines(-2.), 20., 100., now, false);
        assert_eq!(scroll.position(now), (40., false));
        let touch = ScrollEvent {
            delta: ScrollDelta::Pixels(point(px(0.), px(-14.))),
            source: ScrollSource::Touch,
            ..Default::default()
        };
        scroll.wheel(&touch, 20., 100., now, true);
        assert_eq!(scroll.position(now), (54., false));
        assert!(!scroll.wheel(&lines(0.), 20., 100., now, true));
        assert_eq!(scroll.position(now), (54., false));
    }
}
