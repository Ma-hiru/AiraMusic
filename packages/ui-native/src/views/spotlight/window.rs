use super::Spotlight;
use crate::{components::lyric::HEIGHT, state::GlobalState};
use gpui::{App, Context, MouseButton, MouseMoveEvent, Pixels, Size, Window, px, size};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

#[cfg(target_os = "macos")]
fn with_panel(win: &Window, f: impl FnOnce(&objc2_app_kit::NSWindow)) {
    if let Ok(handle) = HasWindowHandle::window_handle(win)
        && let RawWindowHandle::AppKit(handle) = handle.as_raw()
    {
        // SAFETY: 窗口主线程内借用 GPUI 管理的视图，不跨越回调保存裸指针。
        let view = unsafe { handle.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
        if let Some(panel) = view.window() {
            f(&panel);
        }
    }
}

pub(super) fn configure(win: &Window) {
    // GPUI 0.3 的无标题栏分支不会应用 is_resizable，补齐 AppKit 的边缘拖动能力。
    #[cfg(target_os = "macos")]
    with_panel(win, |panel| {
        panel.setStyleMask(panel.styleMask() | objc2_app_kit::NSWindowStyleMask::Resizable);
        panel.setHidesOnDeactivate(false);
    });
    // 改写 styleMask 后 AppKit 会重建原生标题栏，搜索条必须继续覆盖整个顶部。
    #[cfg(target_os = "macos")]
    win.set_native_titlebar_visibility(false);
    let _ = win;
}

pub(super) fn pin(win: &Window, pinned: bool) {
    // macOS 的 PopUp 本身已经位于普通窗口上方，固定时还需允许应用失焦。
    #[cfg(target_os = "macos")]
    with_panel(win, |panel| panel.setHidesOnDeactivate(!pinned));
    #[cfg(target_os = "windows")]
    if let Ok(handle) = HasWindowHandle::window_handle(win)
        && let RawWindowHandle::Win32(handle) = handle.as_raw()
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        // SAFETY: 当前窗口仍存活，仅修改 Z 序，不重新激活或移动窗口。
        unsafe {
            SetWindowPos(
                handle.hwnd.get() as *mut _,
                if pinned { HWND_TOPMOST } else { HWND_NOTOPMOST },
                0,
                0,
                0,
                0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE,
            );
        }
    }
    let _ = (win, pinned);
}

impl Spotlight {
    fn constrained(&self, actual: Size<Pixels>, win: &Window, cx: &App) -> Size<Pixels> {
        let extra = if self.expanded { HEIGHT } else { 0. };
        let mut target = size(
            actual.width.clamp(px(560.), px(1000.)),
            actual.height.clamp(px(360. + extra), px(860. + extra)),
        );
        if let Some(display) = win.display(cx) {
            let area = display.visible_bounds().size;
            target.width = target.width.min(area.width);
            target.height = target.height.min(area.height);
        }
        target
    }
    pub(super) fn resize_move(
        &mut self,
        e: &MouseMoveEvent,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(offset) = self.resize_offset else {
            return;
        };
        if e.pressed_button != Some(MouseButton::Left) {
            self.resize_offset = None;
            return;
        }
        let corner = e.position + offset;
        let target = self.constrained(size(corner.x, corner.y), win, cx);
        if win.bounds().size != target {
            win.resize(target);
        }
        cx.stop_propagation();
    }
    pub(super) fn remember_size(&self, win: &mut Window, cx: &mut App) {
        let actual = win.bounds().size;
        let target = self.constrained(actual, win, cx);
        if actual != target {
            win.resize(target);
        } else {
            GlobalState::remember_spotlight(cx, win);
        }
    }

    pub(super) fn toggle_lyrics(&mut self, win: &mut Window, cx: &mut Context<Self>) {
        self.expanded = !self.expanded;
        GlobalState::set_lyrics_expanded(cx, self.expanded);
        let mut target = win.bounds().size;
        target.height += px(if self.expanded { HEIGHT } else { -HEIGHT });
        if let Some(display) = win.display(cx) {
            target.height = target.height.min(display.visible_bounds().size.height);
        }
        win.resize(target);
        cx.notify();
    }
}
