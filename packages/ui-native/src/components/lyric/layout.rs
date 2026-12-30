use super::word::{Word, shape};
use crate::model::lyric::TimedLine;
use gpui::{Hsla, Pixels, Point, Window, px, white};
use std::{cell::Cell, rc::Rc};

pub const LINE_GAP: f32 = 10.;
const WRAP_GAP: f32 = 5.;
const TRANSLATION_GAP: f32 = 3.;

pub struct Line {
    pub top: f32,
    pub height: f32,
    pub words: Vec<Word>,
    pub origin: Cell<Point<Pixels>>,
}
impl Line {
    pub fn center(&self) -> f32 {
        self.top + self.height * 0.5
    }
    fn new(
        line: &TimedLine,
        top: f32,
        width: f32,
        desktop: Option<(f32, Hsla)>,
        win: &Window,
    ) -> Self {
        let mut words = vec![];
        let mut y = 5.;
        let mut x = 0.;
        let mut first = 0;
        let karaoke = line.words.len() > 1 && !line.credits;
        let (font_size, color) = desktop.unwrap_or((16., white()));
        let scale = font_size / 16.;
        let size = scale
            * if line.credits {
                12.
            } else if line.secondary {
                14.5
            } else {
                16.
            };
        let align = |row: &mut [Word], width_used: f32| {
            // 每个折行单独对齐基线，只有实际含注音的那一行才预留高度。
            let notes = row.iter().map(|word| word.note_space).fold(0., f32::max);
            let mut height = 0.;
            for word in row {
                word.height += notes - word.note_space;
                word.note_space = notes;
                height = f32::max(height, word.height);
                if desktop.is_some() {
                    word.x += (width - width_used).max(0.) * 0.5;
                } else if line.secondary || line.wait {
                    word.x += (width - width_used).max(0.);
                }
            }
            height
        };
        for w in &line.words {
            let mut word = Word::new(w, width, size, karaoke, desktop.map(|_| color), win);
            if x > 0. && (x + word.width > width + 0.01 || line.credits) {
                y += align(&mut words[first..], x) + WRAP_GAP;
                x = 0.;
                first = words.len();
            }
            word.x = x;
            word.y = y;
            x += word.width;
            words.push(word);
        }
        y += align(&mut words[first..], x);
        for text in line
            .translations
            .iter()
            .chain([&line.roman])
            .filter(|s| !s.trim().is_empty())
        {
            let body = shape(
                text,
                11.5 * scale,
                width,
                color.opacity(if desktop.is_some() { 0.9 } else { 0.78 }),
                win,
            );
            let mut sub = Word::subtitle(body, px(18. * scale), line.start);
            if desktop.is_some() {
                sub.x = (width - sub.width).max(0.) * 0.5;
                sub.shadow = Some(shape(
                    text,
                    11.5 * scale,
                    width,
                    gpui::black().opacity(0.85),
                    win,
                ));
            } else if line.secondary {
                sub.x = (width - sub.width).max(0.)
            }
            sub.y = y + TRANSLATION_GAP;
            y = sub.y + sub.height;
            words.push(sub);
        }
        Self {
            top,
            height: (y + 8.).max(22.),
            words,
            origin: Cell::default(),
        }
    }
    pub fn time_at(&self, x: f32, y: f32) -> Option<u32> {
        self.words
            .iter()
            .find(|word| {
                x >= word.x && x <= word.x + word.width && y >= word.y && y <= word.y + word.height
            })
            .map(|w| w.start)
    }
}
pub fn layout(
    lines: &[TimedLine],
    width: f32,
    height: f32,
    desktop: Option<(f32, Hsla)>,
    win: &Window,
) -> Vec<Rc<Line>> {
    let mut top = 0.;
    lines
        .iter()
        .map(|line| {
            let mut row = Line::new(line, top, width, desktop, win);
            // 桌面歌词的可用高度有限。只缩小放不下的句子，保留用户的字号设置。
            if let Some((size, color)) = desktop
                && row.height > height
            {
                let subtitles = line
                    .translations
                    .iter()
                    .chain([&line.roman])
                    .filter(|s| !s.trim().is_empty())
                    .count();
                let padding = 13. + TRANSLATION_GAP * subtitles as f32;
                let fitted = fit_font(size, row.height, height, padding);
                row = Line::new(line, top, width, Some((fitted, color)), win);
            }
            if line.wait {
                // 间奏位于两句之间，只在显示时临时撑开间距。
                row.top -= (row.height + LINE_GAP) * 0.5;
            } else {
                top += row.height + LINE_GAP;
            }
            Rc::new(row)
        })
        .collect()
}

fn fit_font(font: f32, measured: f32, available: f32, padding: f32) -> f32 {
    let ratio = (available - padding) / (measured - padding).max(1.);
    (font * ratio).floor().clamp(9., font)
}

/// 合唱能放下时一起居中；很长的伴唱横跨多句主唱时，跟随最近的主唱。
pub(super) fn focus(rows: &[Rc<Line>], lines: &[TimedLine], active: &[usize], height: f32) -> f32 {
    let first = active.first().copied().unwrap_or(0);
    let last = active.last().copied().unwrap_or(first);
    let top = rows[first].top;
    let bottom = rows[last].top + rows[last].height;
    if bottom - top <= height {
        return (top + bottom) * 0.5;
    }
    let lead = active
        .iter()
        .rev()
        .copied()
        .find(|&i| !lines[i].secondary && !lines[i].credits && !lines[i].wait)
        .unwrap_or(last);
    rows[lead].center()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_fits_notes_and_translation_without_scaling_the_padding() {
        let font = fit_font(54., 54. * 3.15 + 16., 92., 16.);
        assert_eq!(font, 24.);
        assert!(font * 3.15 + 16. <= 92.);
        assert_eq!(fit_font(20., 79., 92., 16.), 20.);
    }
    #[test]
    fn keep_the_lead_visible_when_a_backing_voice_spans_many_lines() {
        let rows: Vec<_> = (0..10)
            .map(|i| {
                Rc::new(Line {
                    top: i as f32 * 60.,
                    height: 60.,
                    words: vec![],
                    origin: Cell::default(),
                })
            })
            .collect();
        let mut lines = vec![TimedLine::default(); rows.len()];
        lines[0].secondary = true;
        lines[9].secondary = true;
        assert_eq!(focus(&rows, &lines, &[], 240.), 30.);
        assert_eq!(focus(&rows, &lines, &[0, 1], 240.), 60.);
        assert_eq!(focus(&rows, &lines, &[0, 8, 9], 240.), 510.);
    }
}
