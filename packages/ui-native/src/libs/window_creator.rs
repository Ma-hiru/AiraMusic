use crate::libs::persist_store::PersistStore;
use crate::libs::store::{Store, StoreItem};
use crate::libs::window_registry::{WindowRegistry, WindowRole};
use crate::model::player::Osd;
use crate::views::{notify::NotifyLayout, osd::OsdView, spotlight::Spotlight};
use gpui::{
    App, AppContext, Bounds, Pixels, Point, Size, Task, WindowBackgroundAppearance, WindowBounds,
    WindowHandle, WindowKind, WindowOptions, px, size,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ops::DerefMut;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct WindowPositon {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
}
impl Into<WindowPositon> for Bounds<Pixels> {
    fn into(self) -> WindowPositon {
        WindowPositon {
            x: self.origin.x.as_f32(),
            y: self.origin.y.as_f32(),
            width: self.size.width.as_f32(),
            height: self.size.height.as_f32(),
        }
    }
}
impl Into<Bounds<Pixels>> for WindowPositon {
    fn into(self) -> Bounds<Pixels> {
        Bounds::new(
            Point::new(self.x.into(), self.y.into()),
            Size::new(self.width.into(), self.height.into()),
        )
    }
}

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
pub struct WindowPositons {
    records: HashMap<WindowRole, WindowPositon>,
}
impl StoreItem for WindowPositons {
    fn key() -> &'static str {
        "window_position"
    }
}

pub struct WindowCreator;
impl WindowCreator {
    pub fn record_pos(cx: &mut App, role: WindowRole, bounds: Bounds<Pixels>) {
        let store = PersistStore::from_global(cx);

        tracing::info!("record window position: {:?}", bounds);

        if let Some(pos) = store.entry::<WindowPositons>().deref_mut() {
            pos.records.insert(role, bounds.into());
        } else {
            tracing::info!("init window position store");
            let mut default = WindowPositons::default();
            default.records.insert(role, bounds.into());
            if !store.set(default) {
                tracing::error!("init window position store failed");
            }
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
            titlebar: None,
            window_background: WindowBackgroundAppearance::Blurred,
            kind: WindowKind::PopUp,
            is_resizable: focus,
            window_min_size: focus.then(|| size(px(560.), px(360.))),
            is_minimizable: false,
            focus,
            ..Default::default()
        }
    }
    pub fn spotlight(cx: &mut App) -> Task<anyhow::Result<WindowHandle<Spotlight>>> {
        WindowRegistry::create_window(
            cx,
            WindowRole::Spotlight,
            Self::popup(cx, 640., 520., true),
            |win, cx| {
                cx.activate(true);
                win.activate_window();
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
        let saved = PersistStore::from_global(cx)
            .get::<WindowPositons>()
            .and_then(|pos| pos.records.get(&WindowRole::Notify).cloned())
            .map(Into::<Bounds<Pixels>>::into);
        let size = size(px(336.0), px(80.0));
        let bounds = match cx.primary_display() {
            Some(display) => {
                let area = display.visible_bounds();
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
            None => Bounds::centered(None, size, cx),
        };

        WindowRegistry::create_window(
            cx,
            WindowRole::Notify,
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_background: WindowBackgroundAppearance::Blurred,
                titlebar: None,
                kind: WindowKind::PopUp,
                focus: false,
                is_resizable: false,
                // 原生滑入时先定位再显示，避免首帧在落点闪一下。
                show: !cfg!(any(target_os = "macos", target_os = "windows")),
                ..Default::default()
            },
            |win, cx| cx.new(|cx| NotifyLayout::new(win, cx)),
        )
    }
}
