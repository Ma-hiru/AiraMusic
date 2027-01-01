use super::Panel;
use crate::{
    libs::{WindowCreator, WindowRegistry, WindowRole, panel},
    model::panel::{PanelKind, TrayAnchor},
};
use gpui::{prelude::*, *};

// 留出透明窗口边缘，系统圆角只裁到空白，面板、背景和滚动列表仍共用同一内容区。
pub(super) const PANEL_INSET: f32 = 4.;

impl PanelKind {
    pub fn role(self) -> WindowRole {
        match self {
            Self::Tray => WindowRole::Tray,
            Self::Mini => WindowRole::Mini,
            Self::Lyric => WindowRole::DesktopLyric,
        }
    }
    fn limits(self) -> (Size<Pixels>, Size<Pixels>, Size<Pixels>) {
        let padding = if self == Self::Lyric {
            0.
        } else {
            2. * PANEL_INSET
        };
        let dims = |w, h| size(px(w + padding), px(h + padding));
        match self {
            Self::Mini => (dims(300., 104.), dims(324., 104.), dims(420., 104.)),
            Self::Lyric => (dims(480., 80.), dims(720., 120.), dims(1100., 320.)),
            Self::Tray => {
                let tray = |height| dims(180., height);
                (tray(200.), tray(540.), tray(540.))
            }
        }
    }
    pub fn constrained(self, requested: Size<Pixels>, available: Size<Pixels>) -> Size<Pixels> {
        let (min, _, max) = self.limits();
        size(
            requested
                .width
                .clamp(min.width, max.width)
                .min(available.width),
            requested
                .height
                .clamp(min.height, max.height)
                .min(available.height),
        )
    }
}

// X11 后端只提供整个 X screen 的边界，不能将单个显示器内的托盘比例直接
// 乘到根窗口上。复用 Electron 给出的工作区，避开其他屏幕和桌面面板。
fn x11_area(screen: Bounds<Pixels>, edges: [f32; 4]) -> Bounds<Pixels> {
    let [left, top, right, bottom] = edges;
    let at = |x: f32, y: f32| {
        point(
            screen.left() + (screen.size.width * x).round(),
            screen.top() + (screen.size.height * y).round(),
        )
    };
    Bounds::from_corners(at(left, top), at(right, bottom))
}

fn fit(
    kind: PanelKind,
    area: Bounds<Pixels>,
    saved: Option<Bounds<Pixels>>,
    anchor: Option<TrayAnchor>,
) -> Bounds<Pixels> {
    let base = kind.limits().1;
    let size = kind.constrained(saved.map_or(base, |b| b.size), area.size);
    let mut origin = area.center() - point(size.width * 0.5, size.height * 0.5);
    if let Some(a) = anchor {
        origin = point(
            area.left() + area.size.width * a.x - size.width * 0.5,
            area.top() + area.size.height * a.y - if a.above { size.height } else { px(0.) },
        );
    } else if let Some(b) = saved {
        origin = b.origin;
    } else if kind == PanelKind::Lyric {
        origin.y = area.bottom() - size.height - px(54.);
    }
    panel::fit_origin(area, point(origin.x.round(), origin.y.round()), size)
}
impl WindowCreator {
    pub fn auxiliary(
        cx: &mut App,
        kind: PanelKind,
        session: u32,
        anchor: Option<TrayAnchor>,
    ) -> Task<anyhow::Result<WindowHandle<Panel>>> {
        let saved = Self::saved_position(cx, kind.role());
        let center = anchor
            .map(|a| point(px(a.display_x), px(a.display_y)))
            .or_else(|| saved.map(|b| b.center()));
        let display = center
            .and_then(|p| {
                // Win32 各屏幕按自身 DPI 换算逻辑坐标，边界可能重叠。托盘传来的是
                // 屏幕中心，优先选中心最接近的屏幕，避免枚举顺序决定弹窗位置。
                cx.displays()
                    .into_iter()
                    .filter(|d| d.bounds().contains(&p))
                    .min_by_key(|d| {
                        let delta = d.bounds().center() - p;
                        delta.x.abs() + delta.y.abs()
                    })
            })
            .or_else(|| cx.primary_display());
        let area = display
            .as_ref()
            .map(|d| {
                if cx.compositor_name() == "X11"
                    && let Some(edges) = anchor.and_then(|a| a.x11_work_area)
                {
                    return x11_area(d.bounds(), edges);
                }
                d.visible_bounds()
            })
            .unwrap_or_else(|| Bounds::centered(None, kind.limits().1, cx));
        let bounds = fit(
            kind,
            area,
            saved.filter(|b| {
                display
                    .as_ref()
                    .is_some_and(|d| d.bounds().contains(&b.center()))
            }),
            anchor,
        );
        let resize = kind != PanelKind::Tray;
        let options = WindowOptions {
            // 后台可见的歌词和跑马灯同样跟随屏幕刷新率，静止时不主动请求绘制。
            inactive_frame_interval: None,
            display_id: display.map(|d| d.id()),
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            focus: kind != PanelKind::Lyric,
            is_resizable: resize && !cfg!(target_os = "windows"),
            window_min_size: resize.then_some(kind.limits().0),
            // 系统模糊会填满整个矩形，包括托盘和迷你播放器的透明留白。
            window_background: WindowBackgroundAppearance::Transparent,
            ..Self::panel()
        };
        WindowRegistry::create_window(cx, kind.role(), options, move |win, cx| {
            panel::transparent_frame(win);
            if kind != PanelKind::Lyric {
                panel::activate_panel(win, cx);
            } else if cx.compositor_name() == "X11" {
                // 歌词不抢焦点，也就没有走 activate_panel 的 X11 初始位置修正。
                panel::place(win, cx, bounds);
            }
            if kind != PanelKind::Tray {
                panel::keep_visible(win);
            }
            #[cfg(target_os = "windows")]
            panel::place(win, cx, bounds);
            cx.new(|cx| Panel::new(kind, session, win, cx))
        })
    }
}

pub(super) fn drag() -> Div {
    panel::drag_handle(div())
        .cursor(CursorStyle::OpenHand)
        .on_mouse_down(MouseButton::Left, |e, w, cx| panel::start_move(e, w, cx))
}

impl Panel {
    pub(super) fn resize_handle(&self, cx: &Context<Self>) -> Div {
        let mini = self.kind == PanelKind::Mini;
        div()
            .absolute()
            .bottom_0()
            .right_0()
            .w(px(if mini { 8. } else { 14. }))
            .h(px(if mini { 104. } else { 14. }))
            .cursor(if mini {
                CursorStyle::ResizeLeftRight
            } else {
                CursorStyle::ResizeUpLeftDownRight
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, e: &MouseDownEvent, win, cx| {
                    let sz = win.viewport_size();
                    this.resize = Some(point(sz.width - e.position.x, sz.height - e.position.y));
                    win.prevent_default();
                    cx.notify();
                    cx.stop_propagation();
                }),
            )
    }
    // 拉宽窗口时指针会先越出窗口，不能只处理根节点上仍处于 hover 的移动事件。
    pub(super) fn resize_listener(cx: &Context<Self>) -> impl IntoElement {
        let view = cx.weak_entity();
        canvas(
            |_, _, _| (),
            move |_, _, win, _| {
                win.on_mouse_event(move |e: &MouseMoveEvent, phase, win, cx| {
                    if phase.capture() {
                        let _ = view.update(cx, |this, cx| this.resize_move(e, win, cx));
                    }
                });
            },
        )
        .absolute()
    }
    fn resize_move(&mut self, e: &MouseMoveEvent, win: &mut Window, cx: &mut Context<Self>) {
        let Some(offset) = self.resize else { return };
        if e.pressed_button != Some(MouseButton::Left) {
            self.resize_end(cx);
            return;
        }
        if let Some(d) = win.display(cx) {
            let pt = e.position + offset;
            let target = self
                .kind
                .constrained(size(pt.x, pt.y), d.visible_bounds().size);
            if target != win.viewport_size() {
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                panel::place(win, cx, Bounds::new(win.bounds().origin, target));
                #[cfg(not(any(target_os = "macos", target_os = "windows")))]
                win.resize(target);
            }
        }
        cx.stop_propagation();
    }
    pub(super) fn resize_end(&mut self, cx: &mut Context<Self>) {
        if self.resize.take().is_some() {
            cx.notify();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{PANEL_INSET, PanelKind, TrayAnchor, fit, x11_area};
    use gpui::{Bounds, point, px, size};
    #[test]
    fn panels_stay_on_the_selected_display() {
        let area = Bounds::new(point(px(-1440.), px(-820.)), size(px(1440.), px(800.)));
        let anchor = TrayAnchor {
            x: 1.,
            y: 1.,
            display_x: -720.,
            display_y: -420.,
            above: true,
            x11_work_area: None,
        };
        let tray = fit(PanelKind::Tray, area, None, Some(anchor));
        assert_eq!(tray.bottom(), area.bottom());
        assert_eq!(tray.right(), area.right());
        let tray = fit(
            PanelKind::Tray,
            area,
            None,
            Some(TrayAnchor {
                x: 0.73,
                y: 0.,
                ..anchor
            }),
        );
        assert_eq!(tray.size.width - px(2. * PANEL_INSET), px(180.));
        assert_eq!(tray.size.height - px(2. * PANEL_INSET), px(540.));
        assert_eq!(tray.left(), tray.left().round());
        let mini = fit(PanelKind::Mini, area, Some(area), None);
        assert_eq!(mini.size.width - px(2. * PANEL_INSET), px(420.));
        assert_eq!(mini.size.height - px(2. * PANEL_INSET), px(104.));
        let lyric = fit(PanelKind::Lyric, area, None, None);
        assert_eq!(lyric.center().x, area.center().x);
        assert_eq!(lyric.size, size(px(720.), px(120.)));
        let large = fit(PanelKind::Lyric, area, Some(area), None);
        assert_eq!(large.size, size(px(1100.), px(320.)));
        assert!(area.contains(&large.center()));
        assert_eq!(lyric.bottom(), area.bottom() - px(54.));
    }

    #[test]
    fn tray_uses_one_x11_monitor_and_stays_clear_of_its_taskbar() {
        let screen = Bounds::new(point(px(0.), px(0.)), size(px(3200.), px(1080.)));
        let area = x11_area(screen, [0.6, 0., 1., 480. / 1080.]);
        let anchor = TrayAnchor {
            x: 0.5,
            y: 1.,
            above: true,
            display_x: 2560.,
            display_y: 260.,
            x11_work_area: None,
        };
        let tray = fit(PanelKind::Tray, area, None, Some(anchor));
        assert_eq!(tray.center().x, px(2560.));
        assert_eq!(tray.top(), px(0.));
        assert_eq!(tray.bottom(), px(480.));
    }
}
