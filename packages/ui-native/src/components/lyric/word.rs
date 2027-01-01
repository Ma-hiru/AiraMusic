use crate::model::lyric::TimedWord;
use gpui::*;

pub(super) fn shape(text: &str, size: f32, width: f32, color: Hsla, win: &Window) -> WrappedLine {
    let text: SharedString = text.replace(['\r', '\n'], " ").into();
    let mut font = win.text_style().font();
    font.weight = if size >= 14. {
        FontWeight::SEMIBOLD
    } else {
        FontWeight::MEDIUM
    };
    let run = TextRun {
        len: text.len(),
        font,
        color,
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    win.text_system()
        .shape_text(text, px(size), &[run], Some(px(width)), None)
        .ok()
        .and_then(|mut l| l.pop())
        .unwrap_or_default()
}

pub(super) struct Word {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub start: u32,
    end: u32,
    body: WrappedLine,
    dim: Option<WrappedLine>,
    pub shadow: Option<WrappedLine>,
    note_height: Pixels,
    note: Option<WrappedLine>,
    pub note_space: f32,
    leading: Pixels,
}
impl Word {
    pub fn new(
        w: &TimedWord,
        width: f32,
        size: f32,
        karaoke: bool,
        desktop: Option<Hsla>,
        notes: bool,
        win: &Window,
    ) -> Self {
        let color = desktop.unwrap_or_else(white);
        let body = shape(&w.text, size, width, color, win);
        let dim = karaoke.then(|| {
            shape(
                &w.text,
                size,
                width,
                if desktop.is_some() {
                    white().opacity(0.78)
                } else {
                    color.opacity(0.35)
                },
                win,
            )
        });
        let scale = if desktop.is_some() { size / 16. } else { 1. };
        let note = (notes && !w.note.is_empty())
            .then(|| shape(&w.note, 8.5 * scale, width, color.opacity(0.85), win));
        let leading = size * 1.4
            + if body.wrap_boundaries.is_empty() {
                0.
            } else {
                4.
            };
        let mut word = Self::subtitle(body, px(leading), w.start);
        word.end = w.end;
        word.dim = dim;
        word.note_height = px(10. * scale);
        word.shadow = desktop.map(|_| shape(&w.text, size, width, black().opacity(0.85), win));
        if let Some(note) = &note {
            // 为连续注音预留分隔，长音节不能与下一个词连成一串。
            let gap = if desktop.is_some() {
                (2.5 * scale).max(2.)
            } else {
                0.
            };
            word.width = word.width.max((note.width().as_f32() + gap).min(width));
            word.note_space = note.size(word.note_height).height.as_f32();
        }
        word.note = note;
        word.height += word.note_space;
        word
    }
    pub fn subtitle(body: WrappedLine, leading: Pixels, start: u32) -> Self {
        let size = body.size(leading);
        Self {
            x: 0.,
            y: 0.,
            width: size.width.as_f32(),
            height: size.height.as_f32(),
            start,
            end: start,
            body,
            dim: None,
            shadow: None,
            note_height: px(10.),
            note: None,
            note_space: 0.,
            leading,
        }
    }
    pub fn paint(
        &self,
        area: Bounds<Pixels>,
        time: u32,
        karaoke: bool,
        win: &mut Window,
        cx: &mut App,
    ) {
        let sung = time >= self.start;
        let elapsed = time.saturating_sub(self.start) as f32;
        let duration = self.end.saturating_sub(self.start).max(1) as f32;
        let progress = if sung {
            (elapsed / duration).min(1.)
        } else {
            0.
        };
        // 逐字只改变着色进度，维持基线不动，注音和翻译不会跟着抖动。
        let y = area.top() + px(self.y);
        let x = area.left() + px(self.x + self.width * 0.5);
        let origin = point(x - self.body.width() * 0.5, y + px(self.note_space));
        if let Some(shadow) = &self.shadow {
            let _ = shadow.paint(
                origin + point(px(0.), px(1.)),
                self.leading,
                TextAlign::Left,
                None,
                win,
                cx,
            );
        }
        if let Some(note) = &self.note {
            let _ = note.paint(
                point(x - note.width() * 0.5, y),
                self.note_height,
                TextAlign::Left,
                None,
                win,
                cx,
            );
        }
        let mut paint = |line: &WrappedLine, win: &mut Window| {
            let _ = line.paint(origin, self.leading, TextAlign::Left, None, win, cx);
        };
        let Some(dim) = self.dim.as_ref().filter(|_| karaoke && progress < 1.) else {
            paint(&self.body, win);
            return;
        };
        if progress <= 0. {
            paint(dim, win);
            return;
        }
        // 不能先画完整暗字再叠亮字。抗锯齿边缘会混入底色，唱完撤掉暗字时整词闪一下。
        // GPUI 会向外取整裁剪区。先对齐物理像素，避免亮暗交界重复绘制一列像素。
        // 首尾延伸到父级裁剪区，保留超出字宽的笔画。
        let clip = win.content_mask().bounds;
        let rows = self.body.wrap_boundaries.len() + 1;
        let filled = progress * rows as f32;
        for i in 0..rows {
            let top = if i == 0 {
                clip.top()
            } else {
                win.pixel_snap(origin.y + self.leading * i)
            };
            let bottom = if i + 1 == rows {
                clip.bottom()
            } else {
                win.pixel_snap(origin.y + self.leading * (i + 1))
            };
            let fraction = filled - i as f32;
            let split = if fraction <= 0. {
                clip.left()
            } else if fraction >= 1. {
                clip.right()
            } else {
                win.pixel_snap(origin.x + self.body.width() * fraction)
            };
            for (line, left, right) in
                [(&self.body, clip.left(), split), (dim, split, clip.right())]
            {
                if right <= left || bottom <= top {
                    continue;
                }
                let bounds = Bounds::from_corners(point(left, top), point(right, bottom));
                win.with_content_mask(Some(ContentMask { bounds }), |win| paint(line, win));
            }
        }
    }
}
