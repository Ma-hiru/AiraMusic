use std::time::Instant;

fn ease(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

pub fn wait_opacity(start: u32, end: u32, time: u32) -> f32 {
    let remaining = time.saturating_sub(start).min(end.saturating_sub(time));
    ease(remaining as f32 / 210.)
}

#[derive(Clone, Copy)]
pub struct Hover {
    from: f32,
    to: f32,
    start: Instant,
}

impl Hover {
    pub fn new(from: f32, inside: bool, now: Instant) -> Self {
        Self {
            from,
            to: if inside { 1. } else { 0. },
            start: now,
        }
    }

    pub fn sample(self, now: Instant, animate: bool) -> (f32, bool) {
        let duration = if self.to == 1. { 0.16 } else { 0.22 };
        let t = now.saturating_duration_since(self.start).as_secs_f32() / duration;
        if !animate || t >= 1. || self.from == self.to {
            (self.to, false)
        } else {
            (self.from + (self.to - self.from) * ease(t), true)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn hover_can_reverse_mid_transition_even_when_playback_is_paused() {
        let now = Instant::now();
        let hover = Hover::new(0., true, now);
        let leaving = now + Duration::from_millis(80);
        let (value, changing) = hover.sample(leaving, true);
        assert!(changing && (value - 0.5).abs() < 0.001);
        assert_eq!(hover.sample(now, false), (1., false));
        let exit = Hover::new(value, false, leaving);
        assert_eq!(exit.sample(leaving, true), (value, true));
        assert_eq!(
            exit.sample(leaving + Duration::from_millis(230), true),
            (0., false)
        );
    }

    #[test]
    fn wait_opacity_leaves_no_space_after_the_last_dot() {
        assert_eq!(wait_opacity(1000, 9000, 900), 0.);
        assert_eq!(wait_opacity(1000, 9000, 5000), 1.);
        assert!(wait_opacity(1000, 9000, 8900) < 0.5);
        assert_eq!(wait_opacity(1000, 9000, 9000), 0.);
        assert_eq!(wait_opacity(1000, 9000, 9500), 0.);
    }
}
