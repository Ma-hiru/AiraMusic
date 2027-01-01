//! 桌面跟唱只排当前声部和相邻两句。字号与尺寸使用 GPUI 逻辑像素，
//! 宽度、换行和注音高度由当前窗口的字体实际测量。
use super::layout::{Format, Line, Placed};
use crate::{libs::scroll_motion::Motion, model::lyric::TimedLine};
use gpui::{Hsla, Window};
use std::time::Instant;

const GAP: f32 = 5.;
const GUTTER: f32 = 28.;

pub(super) struct Viewport {
    pub width: f32,
    pub height: f32,
    pub font: f32,
    pub current_only: bool,
}

#[derive(Default)]
pub(super) struct Page {
    active: Vec<usize>,
    cursor: Option<usize>,
    pub rows: Vec<Placed>,
    shift: Option<Motion>,
}

impl Page {
    // 逐词进度不参与缓存键。窗口、字体或歌词改变时外层清空整页。
    pub fn update(
        &mut self,
        view: &Viewport,
        lines: &[TimedLine],
        active: &[usize],
        time: u32,
        color: Hsla,
        win: &Window,
    ) {
        let cursor = lines.partition_point(|l| l.start <= time);
        if self.active == active && self.cursor == Some(cursor) {
            return;
        }
        let rows = view.arrange(lines, active, cursor, |i, size, format| {
            Line::new(&lines[i], 0., view.width, Some((size, color)), format, win)
        });
        // 从上一页预读句的位置接续，限制位移，避免换行时主唱滑出视口。
        self.shift = None;
        if !view.current_only
            && let Some(new) = rows.first()
            && let Some(old) = self.rows.iter().find(|r| r.index == new.index)
        {
            let bottom = rows
                .iter()
                .filter(|r| active.contains(&r.index))
                .map(|r| r.y + r.line.height)
                .fold(0., f32::max);
            let room = (view.height - bottom).clamp(0., 18.);
            let shift = (old.y - new.y).clamp(-new.y.clamp(0., 18.), room);
            if shift.abs() > 0.5 {
                self.shift = Some(Motion::at(shift));
            }
        }
        self.rows = rows;
        self.active.clear();
        self.active.extend_from_slice(active);
        self.cursor = Some(cursor);
    }

    pub fn offset(&mut self, now: Instant, immediate: bool) -> (f32, bool) {
        if immediate {
            self.shift = None;
        }
        let Some(shift) = self.shift.as_mut() else {
            return (0., false);
        };
        shift.to(0., 22., now);
        shift.position(now)
    }
}

// 轮唱也要能看出换人。相邻行有明确的对唱标记时才将主唱靠左，普通独唱居中。
fn alignment(lines: &[TimedLine], i: usize) -> f32 {
    if lines[i].duet {
        return 1.;
    }
    if lines[i].backing() || lines[i].wait || lines[i].credits {
        return 0.5;
    }
    let before = lines[..i].iter().rev().find(|l| !l.backing());
    let after = lines[i + 1..].iter().find(|l| !l.backing());
    if before.is_some_and(|l| l.duet) || after.is_some_and(|l| l.duet) {
        0.
    } else {
        0.5
    }
}

impl Viewport {
    fn arrange(
        &self,
        lines: &[TimedLine],
        active: &[usize],
        cursor: usize,
        measure: impl Fn(usize, f32, Format) -> Line,
    ) -> Vec<Placed> {
        let vocal = |i: usize| !lines[i].wait && !lines[i].credits && !lines[i].backing();
        let latest = |duet| {
            active
                .iter()
                .rev()
                .copied()
                .find(|&i| vocal(i) && lines[i].duet == duet)
        };
        let main = latest(false);
        let duet = latest(true);
        let partner = main.and(duet);
        let lead = main.or(duet).or_else(|| active.last().copied());
        let Some(lead) = lead else {
            // 前奏尚未开始时只预告下一句，不将其误判为正在演唱。
            if self.current_only || cursor >= lines.len() {
                return vec![];
            }
            let row = measure(cursor, self.font, Format::default());
            if row.height > self.height {
                return vec![];
            }
            return vec![Placed::new(
                cursor,
                0.,
                (self.height - row.height) * 0.5,
                self.width,
                row,
            )];
        };
        let (mut rows, mut used) = self.fit(lead, partner, lines, &measure);
        let compact = Format {
            subtitles: 0,
            notes: false,
            ..Default::default()
        };
        // 长和声可能跨越多个主唱句。只摆放仍然活跃的声部，不把中间已结束的句子带进来。
        for &i in active.iter().rev() {
            if i == lead || partner == Some(i) || lines[i].wait || lines[i].credits {
                continue;
            }
            if used + GAP + 12. > self.height {
                break;
            }
            let mut row = measure(i, self.font, Format::default());
            if used + GAP + row.height > self.height {
                row = measure(i, self.font, compact);
            }
            if used + GAP + row.height <= self.height {
                let y = used + GAP;
                used = y + row.height;
                rows.push(Placed::new(i, 0., y, self.width, row));
            }
        }
        if !self.current_only {
            // 先放下一句，余量足够再放上一句。不为预读缩小正在唱的字。
            let next = (cursor..lines.len()).find(|&i| vocal(i));
            let previous = (0..lead).rev().find(|&i| vocal(i) && !active.contains(&i));
            for (index, above) in [(next, false), (previous, true)] {
                let Some(i) = index else { continue };
                let size = (self.font * 0.8).max(12.);
                if used + GAP + 5. + size * 1.4 > self.height {
                    break;
                }
                let row = measure(
                    i,
                    size,
                    Format {
                        align: alignment(lines, i),
                        ..compact
                    },
                );
                let extra = GAP + row.height;
                if used + extra > self.height {
                    continue;
                }
                if above {
                    for r in &mut rows {
                        r.y += extra;
                    }
                }
                rows.push(Placed::new(
                    i,
                    0.,
                    if above { 0. } else { used + GAP },
                    self.width,
                    row,
                ));
                used += extra;
            }
        }
        for r in &mut rows {
            r.y += (self.height - used).max(0.) * 0.5;
        }
        rows
    }

    fn fit(
        &self,
        lead: usize,
        partner: Option<usize>,
        lines: &[TimedLine],
        measure: &impl Fn(usize, f32, Format) -> Line,
    ) -> (Vec<Placed>, f32) {
        let count =
            |i: usize| lines[i].translations.len() + usize::from(!lines[i].roman.is_empty());
        let subtitles = count(lead).max(partner.map_or(0, count));
        let notes = std::iter::once(lead)
            .chain(partner)
            .any(|i| lines[i].words.iter().any(|w| !w.note.is_empty()));
        let mut format = Format {
            subtitles,
            notes,
            align: if partner.is_some() {
                0.
            } else {
                alignment(lines, lead)
            },
        };
        loop {
            let at = |size| self.place(lead, partner, size, format, measure);
            let full = at(self.font);
            if full.1 <= self.height {
                return full;
            }

            // 优先保留原文与对唱。辅助文字不能让整页缩到难以辨认。
            let mut low = if format.subtitles > 0 || format.notes {
                (self.font * 0.8).ceil().max(12.)
            } else {
                9.
            };
            let mut best = at(low);
            if best.1 <= self.height {
                // 折行、上下排变并排都会改变高度，按实际字形找能放下的最大字号。
                let mut high = self.font;
                while high - low > 1. {
                    let mid = ((low + high) * 0.5).floor();
                    let candidate = at(mid);
                    if candidate.1 <= self.height {
                        low = mid;
                        best = candidate;
                    } else {
                        high = mid;
                    }
                }
                return best;
            }
            match format.subtitles {
                2.. => format.subtitles = 1,
                1 => format.subtitles = 0,
                _ if format.notes => format.notes = false,
                _ => return best,
            }
        }
    }

    fn place(
        &self,
        lead: usize,
        partner: Option<usize>,
        size: f32,
        format: Format,
        measure: &impl Fn(usize, f32, Format) -> Line,
    ) -> (Vec<Placed>, f32) {
        let a = measure(lead, size, format);
        let mut rows = vec![Placed::new(lead, 0., 0., self.width, a)];
        let mut height = rows[0].line.height;
        if let Some(i) = partner {
            let mut b = measure(
                i,
                size,
                Format {
                    align: 1.,
                    ..format
                },
            );
            let half = (self.width - GUTTER) * 0.5;
            if rows[0].line.words.iter().all(|w| w.x + w.width <= half)
                && b.words.iter().all(|w| w.x >= self.width - half)
            {
                // 两侧各有独立的命中区域，右侧文字坐标转换到自己的局部坐标。
                let left = self.width - half;
                for word in &mut b.words {
                    word.x -= left;
                }
                rows[0].width = half;
                height = height.max(b.height);
                rows.push(Placed::new(i, left, 0., half, b));
            } else {
                let y = height + GAP;
                height = y + b.height;
                rows.push(Placed::new(i, 0., y, self.width, b));
            }
        }
        (rows, height)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::lyric::word::Word;
    use crate::model::lyric::TimedWord;
    use gpui::{point, px};

    fn viewport() -> Viewport {
        Viewport {
            width: 700.,
            height: 92.,
            font: 16.,
            current_only: false,
        }
    }

    // 不依赖操作系统内置字体，指定测量结果来验证排版与命中区域。
    fn measured(width: f32, height: f32, x: f32, at: u32) -> Line {
        let mut word = Word::subtitle(Default::default(), px(height), at);
        word.width = width;
        word.x = x;
        word.height = height;
        Line {
            top: 0.,
            height,
            words: vec![word],
            origin: Default::default(),
        }
    }

    fn duet() -> TimedLine {
        TimedLine {
            duet: true,
            secondary: true,
            ..Default::default()
        }
    }

    #[test]
    fn context_fits_whole_lines_and_never_displaces_the_current_voice() {
        let lines = vec![TimedLine::default(); 3];
        let mut v = viewport();
        let measure =
            |i: usize, _: f32, _: Format| measured(120., if i == 1 { 30. } else { 24. }, 0., 0);
        for (height, expected) in [(52., vec![1]), (75., vec![1, 2]), (92., vec![1, 2, 0])] {
            v.height = height;
            let rows = v.arrange(&lines, &[1], 2, measure);
            assert_eq!(rows.iter().map(|r| r.index).collect::<Vec<_>>(), expected);
            assert!(
                rows.iter()
                    .all(|r| r.y >= 0. && r.y + r.line.height <= height)
            );
        }
        v.current_only = true;
        assert_eq!(v.arrange(&lines, &[1], 2, measure).len(), 1);
        assert!(v.arrange(&lines, &[], 0, measure).is_empty());
    }

    #[test]
    fn side_by_side_duet_has_separate_seek_targets_and_long_lines_stack() {
        let lines = [TimedLine::default(), duet()];
        let mut v = viewport();
        for width in [700., 460.] {
            v.width = width;
            let rows = v.arrange(&lines, &[0, 1], 2, |i, _, f| {
                measured(285., 30., (width - 285.) * f.align, 100 + i as u32)
            });
            let (a, b) = (&rows[0], &rows[1]);
            assert_eq!(a.y == b.y, width == 700.);
            let p = point(px(width - 5.), px(b.y + 2.));
            assert!(!a.hit(p, 0.) && b.hit(p, 0.));
            assert_eq!(b.line.time_at(width - b.x - 5., 2.), Some(101));
            assert_eq!(a.line.time_at(1., 2.), Some(100));
        }
    }

    #[test]
    fn current_only_keeps_long_backing_and_both_vocals_but_skips_expired_lines() {
        let mut lines = vec![TimedLine::default(); 8];
        lines[0].secondary = true;
        lines[6] = duet();
        let mut v = viewport();
        v.current_only = true;
        let rows = v.arrange(&lines, &[0, 5, 6], 7, |_, _, f| {
            measured(100., 24., 600. * f.align, 0)
        });
        assert_eq!(rows.iter().map(|r| r.index).collect::<Vec<_>>(), [5, 6, 0]);
        assert_eq!(alignment(&lines, 5), 0.);
        assert_eq!(alignment(&lines, 6), 1.);
        assert_eq!(alignment(&lines, 1), 0.5);
    }

    #[test]
    fn annotations_and_multiple_translations_compact_before_originals() {
        let mut lines = [TimedLine::default(), duet()];
        for l in &mut lines {
            l.translations = vec!["译文".into(), "Translation".into()];
            l.roman = "hana".into();
            l.words.push(TimedWord {
                note: "はな".into(),
                ..Default::default()
            });
        }
        let mut v = viewport();
        for (height, expected) in [(200., 3), (74., 1), (52., 0)] {
            v.height = height;
            let rows = v.arrange(&lines, &[0, 1], 2, |_, _, f| {
                assert!(f.notes);
                measured(80., 30. + 25. * f.subtitles as f32, 620. * f.align, 0)
            });
            assert_eq!(rows.len(), 2);
            for row in rows {
                assert_eq!(row.line.height, 30. + 25. * expected as f32);
                assert!(row.y + row.line.height <= height);
            }
        }
    }
}
