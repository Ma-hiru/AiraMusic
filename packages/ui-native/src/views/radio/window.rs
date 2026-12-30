use super::Radio;
use crate::libs::{WindowCreator, WindowRegistry, WindowRole, panel};
use gpui::{prelude::*, *};

pub fn fit(area: Bounds<Pixels>, origin: Option<Point<Pixels>>, expanded: bool) -> Bounds<Pixels> {
    let (w, h) = if expanded { (640., 320.) } else { (472., 288.) };
    let scale = (area.size.width.as_f32() * 0.95 / w)
        .min(area.size.height.as_f32() * 0.95 / h)
        .min(1.);
    let size = size(px((w * scale).round()), px((h * scale).round()));
    let pt = origin.unwrap_or_else(|| area.center() - point(size.width * 0.5, size.height * 0.5));
    panel::fit_origin(area, pt, size)
}

impl WindowCreator {
    pub fn radio(cx: &mut App, session: u32) -> Task<anyhow::Result<WindowHandle<Radio>>> {
        let previous = Self::saved_position(cx, WindowRole::Radio);
        let display = previous
            .and_then(|last| {
                cx.displays()
                    .into_iter()
                    .find(|d| d.bounds().contains(&last.center()))
            })
            .or_else(|| cx.primary_display());
        let bounds = display
            .as_ref()
            .map(|d| {
                let origin = previous
                    .filter(|b| d.bounds().contains(&b.center()))
                    .map(|b| b.origin);
                fit(d.visible_bounds(), origin, true)
            })
            .unwrap_or_else(|| Bounds::centered(None, size(px(640.), px(320.)), cx));
        let options = WindowOptions {
            // 后台可见的歌词和跑马灯同样跟随屏幕刷新率，静止时不主动请求绘制。
            inactive_frame_interval: None,
            display_id: display.map(|d| d.id()),
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            is_resizable: false,
            focus: true,
            ..Self::panel()
        };
        WindowRegistry::create_window(cx, WindowRole::Radio, options, move |win, cx| {
            panel::activate_panel(win, cx);
            cx.new(|cx| Radio::new(session, win, cx))
        })
    }
}

pub fn resize(win: &mut Window, cx: &App, expanded: bool) {
    let Some(display) = win.display(cx) else {
        return;
    };
    let current = win.bounds();
    let target = fit(display.visible_bounds(), Some(current.origin), expanded);
    panel::place(win, cx, target);
}

#[cfg(test)]
mod tests {
    use super::fit;
    use gpui::{Bounds, point, px, size};
    #[test]
    fn toggles_on_secondary_display_do_not_accumulate_rounding() {
        for (x, y) in [(-1280., 0.), (0., -720.)] {
            let area = Bounds::new(point(px(x), px(y)), size(px(1280.), px(720.)));
            let mut origin = point(px(x + 1200.), px(y + 700.));
            for _ in 0..10 {
                let expanded = fit(area, Some(origin), true);
                assert_eq!(expanded.size, size(px(640.), px(320.)));
                assert_eq!(expanded.bottom(), area.bottom());
                assert_eq!(expanded.right(), area.right());
                let small = fit(area, Some(expanded.origin), false);
                assert_eq!(small.size, size(px(472.), px(288.)));
                origin = small.origin;
            }
        }
        let area = Bounds::new(point(px(-600.), px(27.)), size(px(600.), px(480.)));
        assert_eq!(fit(area, None, true).size, size(px(570.), px(285.)));
    }
}
