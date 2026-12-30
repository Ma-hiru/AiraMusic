use crate::libs::persist_store::PersistStore;
use crate::libs::store::{Store, StoreItem};
use crate::libs::window_registry::{WindowRegistry, WindowRole};
use crate::model::player::Osd;
use crate::views::{
    notify::{self, NotifyLayout},
    osd::OsdView,
    spotlight::Spotlight,
};
use gpui::{
    App, AppContext, Bounds, Pixels, Point, Size, Task, WindowBounds, WindowHandle, WindowKind,
    WindowOptions, px, size,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct WindowPosition {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
}
impl From<Bounds<Pixels>> for WindowPosition {
    fn from(bounds: Bounds<Pixels>) -> Self {
        WindowPosition {
            x: bounds.origin.x.as_f32(),
            y: bounds.origin.y.as_f32(),
            width: bounds.size.width.as_f32(),
            height: bounds.size.height.as_f32(),
        }
    }
}
impl From<WindowPosition> for Bounds<Pixels> {
    fn from(position: WindowPosition) -> Self {
        Bounds::new(
            Point::new(position.x.into(), position.y.into()),
            Size::new(position.width.into(), position.height.into()),
        )
    }
}

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
pub struct WindowPositions {
    records: HashMap<WindowRole, WindowPosition>,
}
impl StoreItem for WindowPositions {
    fn key() -> &'static str {
        "window_position"
    }
}

pub struct WindowCreator;
impl WindowCreator {
    pub fn record_pos(cx: &mut App, role: WindowRole, bounds: Bounds<Pixels>) {
        let store = PersistStore::from_global(cx);

        let mut positions = store.get::<WindowPositions>().unwrap_or_default();
        positions.records.insert(role, bounds.into());
        if store.set(positions)
            && let Err(err) = store.sync()
        {
            tracing::warn!("save window position: {err}");
        }
    }

    pub(crate) fn saved_position(cx: &mut App, role: WindowRole) -> Option<Bounds<Pixels>> {
        PersistStore::from_global(cx)
            .get::<WindowPositions>()
            .and_then(|pos| pos.records.get(&role).cloned())
            .map(Into::into)
    }

    pub(crate) fn panel() -> WindowOptions {
        WindowOptions {
            titlebar: None,
            app_id: Some("com.mahiru.airamusic".into()),
            window_background: super::panel::PanelSurface::initial_background(),
            kind: WindowKind::PopUp,
            is_minimizable: false,
            ..Default::default()
        }
    }

    fn popup(cx: &App, width: f32, height: f32, focus: bool) -> WindowOptions {
        let mut bounds = Bounds::centered(None, size(px(width), px(height)), cx);
        let saved = crate::state::GlobalState::spotlight_bounds(cx).filter(|_| focus);
        if let Some((_, previous)) = saved {
            bounds.size = previous.size;
        }
        let saved = saved.and_then(|(id, previous)| {
            cx.find_display(id)
                .map(|display| (display, previous.origin))
        });
        let display = saved
            .as_ref()
            .map(|(display, _)| display.clone())
            .or_else(|| cx.primary_display());
        if let Some(display) = &display {
            let area = display.visible_bounds();
            bounds.size.width = bounds.size.width.min(area.size.width);
            bounds.size.height = bounds.size.height.min(area.size.height);
            bounds.origin.x = area.left() + (area.size.width - bounds.size.width) * 0.5;
            let free = area.size.height - bounds.size.height;
            bounds.origin.y = area.top()
                + if focus {
                    (free * 0.4).min((free - px(crate::components::lyric::HEIGHT)).max(px(0.)))
                } else {
                    free.min(px(24.))
                };
            // 仅留在本次进程的内存中，外接屏移除或工作区变化时回退到可见范围。
            if let Some((_, origin)) = saved {
                bounds.origin.x = origin
                    .x
                    .clamp(area.left(), area.right() - bounds.size.width);
                bounds.origin.y = origin
                    .y
                    .clamp(area.top(), area.bottom() - bounds.size.height);
            }
        }
        WindowOptions {
            display_id: display.map(|display| display.id()),
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            // Win32 PopUp 没有系统缩放边框，但 GPUI 会优先把顶部判为 HTTOP，
            // 遮住拖动区。Windows 保留 Spotlight 已有的右下角缩放手柄。
            is_resizable: focus && !cfg!(target_os = "windows"),
            window_min_size: focus.then(|| size(px(560.), px(360.))),
            focus,
            ..Self::panel()
        }
    }
    pub fn spotlight(cx: &mut App) -> Task<anyhow::Result<WindowHandle<Spotlight>>> {
        WindowRegistry::create_window(
            cx,
            WindowRole::Spotlight,
            Self::popup(cx, 640., 520., true),
            |win, cx| {
                super::panel::activate_panel(win, cx);
                cx.new(|cx| Spotlight::new(win, cx))
            },
        )
    }
    pub fn osd(cx: &mut App, data: Osd) -> Task<anyhow::Result<WindowHandle<OsdView>>> {
        WindowRegistry::create_window(
            cx,
            WindowRole::Osd,
            Self::popup(cx, 392., 66., false),
            |win, cx| cx.new(|cx| OsdView::new(data, win, cx)),
        )
    }

    pub fn notify(cx: &mut App) -> Task<anyhow::Result<WindowHandle<NotifyLayout>>> {
        let saved = Self::saved_position(cx, WindowRole::Notify);
        let size = Self::notify_size();
        let bounds = match cx.primary_display() {
            Some(display) => Self::notify_bounds(display.visible_bounds(), size, saved),
            None => Bounds::centered(None, size, cx),
        };

        WindowRegistry::create_window(
            cx,
            WindowRole::Notify,
            Self::notify_options(bounds),
            |win, cx| cx.new(|cx| NotifyLayout::new(win, cx)),
        )
    }

    pub(crate) fn notify_size() -> Size<Pixels> {
        size(px(notify::WIDTH), px(notify::HEADER_HEIGHT))
    }

    fn notify_bounds(
        area: Bounds<Pixels>,
        size: Size<Pixels>,
        saved: Option<Bounds<Pixels>>,
    ) -> Bounds<Pixels> {
        saved
            .filter(|b| {
                b.size == size
                    && b.left() >= area.left()
                    && b.top() >= area.top()
                    && b.right() <= area.right()
                    && b.bottom() <= area.bottom()
            })
            .unwrap_or_else(|| {
                let x = (area.right() - size.width - px(20.)).max(area.left());
                let y = (area.bottom() - size.height - px(20.)).max(area.top());
                Bounds::new(Point::new(x, y), size)
            })
    }

    fn notify_options(bounds: Bounds<Pixels>) -> WindowOptions {
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            focus: false,
            is_resizable: false,
            // Win32 隐藏创建只会缓存 placement，直到 activate 才应用。通知不能抢焦点，
            // 交给 GPUI 用 SW_SHOWNOACTIVATE 一次性应用目标位置、大小和显示器 DPI。
            show: !cfg!(target_os = "macos"),
            ..Self::panel()
        }
    }
}

#[test]
fn notify_uses_logical_size_and_ignores_stale_placement() {
    let area = Bounds::new(Point::default(), size(px(1200.), px(800.)));
    let normal = WindowCreator::notify_size();
    let bounds = WindowCreator::notify_bounds(area, normal, Some(area));
    assert_eq!(bounds.origin, gpui::point(px(844.), px(700.)));
    let device = bounds.to_device_pixels(1.5);
    assert_eq!((device.size.width.0, device.size.height.0), (504, 120));
    let options = WindowCreator::notify_options(bounds);
    assert!(!options.focus && !options.is_resizable);
    if cfg!(target_os = "windows") {
        assert!(options.show, "Win32 必须在创建时应用 placement");
    }
    let dragged = Bounds::new(gpui::point(px(20.), px(50.)), normal);
    assert_eq!(
        WindowCreator::notify_bounds(area, normal, Some(dragged)),
        dragged
    );
}
