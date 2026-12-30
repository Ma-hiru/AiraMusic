use crate::model::{lyric::TimedLine, player::Progress};
use std::time::Instant;

pub struct Clock {
    seconds: f64,
    duration: f64,
    updated: Instant,
    running: bool,
    track: i64,
}
impl Clock {
    pub fn new(progress: &Progress, running: bool, now: Instant) -> Self {
        Self {
            seconds: progress.seconds,
            duration: progress.duration,
            updated: now,
            running,
            track: progress.track_id,
        }
    }
    fn sample(&self, now: Instant) -> f64 {
        let elapsed = if self.running {
            now.duration_since(self.updated).as_secs_f64()
        } else {
            0.
        };
        (self.seconds + elapsed).clamp(0., self.duration.max(0.))
    }
    pub fn running(&self, time: u32) -> bool {
        self.running && time < (self.duration * 1000.) as u32
    }
    pub fn ms(&self, now: Instant) -> u32 {
        (self.sample(now) * 1000.) as u32
    }
    pub fn sync(&mut self, p: &Progress, running: bool, now: Instant) {
        let predicted = self.sample(now);
        let snap = p.immediate
            || !running
            || !self.running
            || self.track != p.track_id
            || (p.seconds - predicted).abs() > 0.16;
        *self = Self::new(p, running, now);
        if !snap {
            self.seconds = predicted + (p.seconds - predicted) * 0.35;
        }
    }
}

// 记录每个前缀的最晚结束时间。长和声跨越任意多行时也不能被后来的主唱挤掉。
pub struct Timeline {
    ends: Vec<u32>,
    current: Vec<usize>,
    pub next: Option<u32>,
}
impl Timeline {
    pub fn new(lines: &[TimedLine]) -> Self {
        let mut last = 0;
        Self {
            ends: lines
                .iter()
                .map(|line| {
                    last = last.max(line.end);
                    last
                })
                .collect(),
            current: Vec::new(),
            next: None,
        }
    }
    pub fn active(&mut self, lines: &[TimedLine], ms: u32) -> &[usize] {
        let end = lines.partition_point(|l| l.start <= ms);
        let start = self.ends[..end].partition_point(|&time| time <= ms);
        self.current.clear();
        self.next = lines.get(end).map(|l| l.start);
        for (i, line) in lines.iter().enumerate().take(end).skip(start) {
            if line.end > ms {
                self.current.push(i);
                self.next = Some(self.next.map_or(line.end, |n| n.min(line.end)));
            }
        }
        // 普通歌词在空档保持高亮。间奏点只在自己的时间段内出现，不能被兜底逻辑选回。
        if self.current.is_empty() && end > 0 && !lines[end - 1].wait {
            self.current.push(end - 1);
        }
        &self.current
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    #[test]
    fn follows_overlaps_and_seeks_through_gaps() {
        let mut lines: Vec<_> = (1..20)
            .map(|n| TimedLine {
                start: n * 100,
                end: n * 100 + 80,
                ..Default::default()
            })
            .collect();
        lines[0].end = 1800;
        let mut t = Timeline::new(&lines);
        assert!(t.active(&lines, 50).is_empty());
        assert_eq!(t.active(&lines, 1650), vec![0, 15]);
        assert_eq!(t.active(&lines, 2500), vec![18]);
        assert_eq!(t.active(&lines, 295), vec![0]);
        assert_eq!(t.active(&lines, 120), vec![0]);
    }
    #[test]
    fn interludes_expire_in_gaps_and_reappear_on_backward_seek() {
        let lines = [
            TimedLine {
                start: 0,
                end: 900,
                ..Default::default()
            },
            TimedLine {
                start: 1000,
                end: 7000,
                wait: true,
                ..Default::default()
            },
            TimedLine {
                start: 7020,
                end: 8000,
                ..Default::default()
            },
        ];
        let mut t = Timeline::new(&lines);
        assert_eq!(t.active(&lines, 970), &[0]);
        assert_eq!(t.next, Some(1000));
        assert_eq!(t.active(&lines, 1000), &[1]);
        assert_eq!(t.next, Some(7000));
        assert!(t.active(&lines, 7000).is_empty());
        assert_eq!(t.next, Some(7020));
        assert_eq!(t.active(&lines, 7020), &[2]);
        assert_eq!(t.active(&lines, 3000), &[1]);
        assert!(t.active(&lines, 7001).is_empty());
    }
    #[test]
    fn interpolates_then_freezes_and_snaps() {
        let now = Instant::now();
        let p = Progress {
            track_id: 1,
            seconds: 4.,
            duration: 50.,
            ..Default::default()
        };
        let mut t = Clock::new(&p, true, now);
        let next = now + Duration::from_millis(500);
        assert_eq!(t.ms(next), 4500);
        t.sync(&p, false, next);
        assert_eq!(t.ms(next + Duration::from_secs(3)), 4000);
        t.sync(
            &Progress {
                immediate: true,
                seconds: 31.,
                ..p
            },
            true,
            next,
        );
        assert_eq!(t.ms(next), 31000);
    }
}
