use gpui::{prelude::*, *};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};

const SPEED: f32 = 28.;
const HOLD: f32 = 2.;

// 两端使用同一段首尾间距。即使是很窄的标签，也至少有 3/4 的宽度显示文字。
fn period(length: f32, width: f32) -> f32 {
    length + (width * 0.25).min(28.)
}
fn offset(length: f32, width: f32, elapsed: f32) -> f32 {
    -(((elapsed - HOLD).max(0.) * SPEED) % period(length, width))
}

#[derive(Default)]
struct Measure {
    text: String,
    line: Rc<ShapedLine>,
    length: f32,
    width: Option<f32>,
}
pub struct Marquee {
    id: &'static str,
    size: f32,
    bold: bool,
    centered: bool,
    fit: bool,
    measured: RefCell<Measure>,
    start: Cell<Instant>,
    hover: Rc<Cell<Option<Instant>>>,
    paused: Rc<Cell<Duration>>,
}
impl Marquee {
    pub fn new(id: &'static str, size: f32, bold: bool) -> Self {
        Self {
            id,
            size,
            bold,
            centered: false,
            fit: false,
            measured: Default::default(),
            start: Cell::new(Instant::now()),
            hover: Default::default(),
            paused: Default::default(),
        }
    }
    pub fn centered(mut self) -> Self {
        self.centered = true;
        self
    }

    pub fn fitted(mut self) -> Self {
        self.fit = true;
        self
    }

    fn initial_offset(&self, width: f32, length: f32) -> f32 {
        if self.centered {
            (width - length).max(0.) * 0.5
        } else {
            0.
        }
    }

    /// 布局和绘制复用同一行字形，容器宽度变化时无需重新排字。
    pub fn text_width(&self, text: &str, win: &Window) -> f32 {
        let mut m = self.measured.borrow_mut();
        if m.text != text {
            let mut font = win.text_style().font();
            font.weight = if self.bold {
                FontWeight::SEMIBOLD
            } else {
                FontWeight::MEDIUM
            };
            let label: SharedString = text.replace(['\r', '\n'], " ").into();
            let run = TextRun {
                len: label.len(),
                font,
                color: white(),
                background_color: None,
                underline: None,
                strikethrough: None,
            };
            m.line = Rc::new(
                win.text_system()
                    .shape_line(label, px(self.size), &[run], None),
            );
            m.length = m.line.width().as_f32().ceil();
            m.text = text.to_owned();
            m.width = None;
        }
        m.length
    }

    pub fn row(&self, text: &str, width: f32, win: &Window, cx: &App) -> Stateful<Div> {
        self.linked_row(
            text,
            width,
            win,
            cx,
            std::iter::empty::<(std::ops::Range<usize>, fn(usize) -> Stateful<Div>)>(),
        )
    }
    pub fn linked_row(
        &self,
        text: &str,
        width: f32,
        win: &Window,
        cx: &App,
        links: impl IntoIterator<Item = (std::ops::Range<usize>, impl Fn(usize) -> Stateful<Div>)>,
    ) -> Stateful<Div> {
        let now = Instant::now();
        let length = self.text_width(text, win);
        let mut m = self.measured.borrow_mut();
        if m.width != Some(width) {
            m.width = Some(width);
            self.start.set(now);
            self.paused.set(Duration::ZERO);
            if self.hover.get().is_some() {
                self.hover.set(Some(now));
            }
        }
        let width = if self.fit { width.min(length) } else { width };
        let hover = self.hover.clone();
        let paused = self.paused.clone();
        let mut x = self.initial_offset(width, length);
        let running = length > width + 2. && win.is_visible() && !cx.reduce_motion();
        if running {
            let elapsed = hover
                .get()
                .unwrap_or(now)
                .saturating_duration_since(self.start.get())
                .saturating_sub(paused.get())
                .as_secs_f32();
            x = offset(length, width, elapsed);
            if hover.get().is_none() {
                win.request_animation_frame();
            }
        }
        let height = px(self.size + 4.);
        let mut container = div()
            .id(self.id)
            .relative()
            .w(px(width))
            .h(height)
            .overflow_hidden()
            .on_hover(move |inside, win, _| {
                if *inside {
                    hover.set(Some(Instant::now()));
                } else if let Some(t) = hover.take() {
                    paused.set(paused.get() + t.elapsed());
                }
                win.refresh();
            });
        // 布局阶段会把位置吸附到整像素，1x 屏幕上慢速移动时明显跳动。
        // 直接在缓存的字形上应用小数位移，让 GPUI 使用亚像素字形缓存。
        let line = m.line.clone();
        let next = x + period(length, width);
        let starts = [Some(px(x)), (running && next < width).then_some(px(next))];
        container = container.child(
            canvas(
                |_, _, _| (),
                move |area, _, win, cx| {
                    for left in starts.into_iter().flatten() {
                        let _ = line.paint(
                            area.origin + point(left, px(0.)),
                            height,
                            TextAlign::Left,
                            None,
                            win,
                            cx,
                        );
                    }
                },
            )
            .size_full(),
        );
        for (range, target) in links {
            let start = m.line.x_for_index(range.start);
            let end = m.line.x_for_index(range.end);
            for (copy, origin) in starts.into_iter().flatten().enumerate() {
                let left = origin + start.min(end);
                let width_px = (end - start).abs();
                if left < px(width) && left + width_px > px(0.) {
                    container = container.child(
                        target(copy)
                            .absolute()
                            .top_0()
                            .left(left)
                            .w(width_px)
                            .h(height),
                    );
                }
            }
        }
        container
    }
}

#[cfg(test)]
mod tests {
    use super::{Marquee, offset};
    #[test]
    fn short_artists_start_at_the_cover_edge_and_titles_stay_centered() {
        let artists = Marquee::new("artists", 10., false);
        let title = Marquee::new("title", 12., true).centered();
        assert_eq!(artists.initial_offset(100., 50.), 0.);
        assert_eq!(title.initial_offset(140., 50.), 45.);
        assert_eq!(artists.initial_offset(100., 180.), 0.);
    }
    #[test]
    fn incoming_text_precedes_the_end_of_the_outgoing_copy() {
        let x = |t| offset(140., 84., t);
        let step = super::period(140., 84.);
        assert_eq!(step, 161.);
        assert_eq!(x(1.), 0.);
        assert_eq!(x(4.), -56.);
        assert!(140. + x(6.) > 0. && x(6.) + step < 84.);
        assert_eq!(x(7.75), 0.);
        assert_eq!(x(8.75), -28.);
        assert_eq!(super::period(480., 350.), 508.);
    }
}
