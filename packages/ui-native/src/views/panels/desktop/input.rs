// 锁定时只保留解锁按钮所在的角。X11 和 Wayland 支持设置窗口输入区域，
// AppKit 与 Win32 在锁定期间按低频系统指针位置切换整窗穿透。
use gpui::{Bounds, Pixels, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// GPUI 的 PopUp 即使隐藏标题栏，仍有系统绘制的边线和窗口阴影。
pub(super) fn transparent_frame(win: &Window) {
    #[cfg(target_os = "macos")]
    if let Ok(handle) = HasWindowHandle::window_handle(win)
        && let RawWindowHandle::AppKit(h) = handle.as_raw()
    {
        use objc2_app_kit::{NSView, NSWindowStyleMask as Mask};
        // SAFETY: 在主线程借用当前窗口的 contentView，不保留原生指针。
        let view = unsafe { h.ns_view.cast::<NSView>().as_ref() };
        if let Some(panel) = view.window() {
            let mut mask = panel.styleMask();
            mask.remove(Mask::Titled | Mask::FullSizeContentView | Mask::Resizable);
            panel.setStyleMask(mask);
            panel.setOpaque(false);
            panel.setHasShadow(false);
        }
    }
    #[cfg(target_os = "windows")]
    if let Ok(handle) = HasWindowHandle::window_handle(win)
        && let RawWindowHandle::Win32(h) = handle.as_raw()
    {
        use windows_sys::Win32::Graphics::Dwm::{DWMWA_BORDER_COLOR, DwmSetWindowAttribute};
        let none: u32 = 0xfffffffe; // DWMWA_COLOR_NONE
        // SAFETY: 窗口和 COLORREF 都在调用期间有效，旧版系统不支持该属性时自动回退。
        unsafe {
            DwmSetWindowAttribute(
                h.hwnd.get() as _,
                DWMWA_BORDER_COLOR as u32,
                std::ptr::from_ref(&none).cast(),
                std::mem::size_of_val(&none) as u32,
            );
        }
    }
    let _ = win;
}

#[cfg(target_os = "macos")]
pub fn apply(win: &Window, button: Option<Bounds<Pixels>>) -> bool {
    let Ok(handle) = HasWindowHandle::window_handle(win) else {
        return false;
    };
    let RawWindowHandle::AppKit(h) = handle.as_raw() else {
        return false;
    };
    // SAFETY: 只在本次 GPUI 主线程回调借用 NSView 和所属窗口。
    let view = unsafe { h.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
    if let Some(panel) = view.window() {
        let p = panel.mouseLocationOutsideOfEventStream();
        let pt = gpui::point(
            gpui::px(p.x as f32),
            win.viewport_size().height - gpui::px(p.y as f32),
        );
        let pass = button.is_some_and(|rect| !rect.contains(&pt));
        if panel.ignoresMouseEvents() != pass {
            panel.setIgnoresMouseEvents(pass);
        }
        return Bounds::new(gpui::Point::default(), win.viewport_size()).contains(&pt);
    }
    false
}

#[cfg(target_os = "windows")]
pub fn apply(win: &Window, button: Option<Bounds<Pixels>>) -> bool {
    use windows_sys::Win32::{
        Foundation::POINT, Graphics::Gdi::ScreenToClient, UI::WindowsAndMessaging::*,
    };
    let Ok(handle) = HasWindowHandle::window_handle(win) else {
        return false;
    };
    let RawWindowHandle::Win32(h) = handle.as_raw() else {
        return false;
    };
    let hwnd = h.hwnd.get() as *mut std::ffi::c_void;
    // SAFETY: HWND 由本次回调的窗口持有，在 UI 线程同步读取客户区和扩展样式。
    unsafe {
        let mut p = POINT::default();
        let valid = GetCursorPos(&mut p) != 0 && ScreenToClient(hwnd, &mut p) != 0;
        let pt = gpui::point(
            gpui::px(p.x as f32 / win.scale_factor()),
            gpui::px(p.y as f32 / win.scale_factor()),
        );
        let pass = button.is_some_and(|rect| valid && !rect.contains(&pt));
        let old = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let next = if pass {
            old | WS_EX_TRANSPARENT
        } else {
            old & !WS_EX_TRANSPARENT
        };
        if old != next {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next as isize);
        }
        valid && Bounds::new(gpui::Point::default(), win.viewport_size()).contains(&pt)
    }
}

#[cfg(any(target_os = "linux", target_os = "freebsd"))]
pub fn apply(win: &Window, button: Option<Bounds<Pixels>>) {
    use x11rb::protocol::{
        shape::{self, SK, SO},
        xproto::{ClipOrdering, Rectangle},
    };
    let Ok(handle) = HasWindowHandle::window_handle(win) else {
        return;
    };
    let id = match handle.as_raw() {
        RawWindowHandle::Xcb(h) => h.window.get(),
        RawWindowHandle::Xlib(h) => h.window as u32,
        _ => {
            win.set_input_region(button.as_ref().map(std::slice::from_ref));
            return;
        }
    };
    let Ok((conn, _)) = x11rb::connect(None) else {
        return;
    };
    let request = if let Some(rect) = button {
        let scale = win.scale_factor();
        let area = Rectangle {
            x: (rect.left().as_f32() * scale).round() as i16,
            y: (rect.top().as_f32() * scale).round() as i16,
            width: (rect.size.width.as_f32() * scale).ceil() as u16,
            height: (rect.size.height.as_f32() * scale).ceil() as u16,
        };
        shape::rectangles(
            &conn,
            SO::SET,
            SK::INPUT,
            ClipOrdering::UNSORTED,
            id,
            0,
            0,
            &[area],
        )
    } else {
        shape::mask(&conn, SO::SET, SK::INPUT, id, 0, 0, x11rb::NONE)
    };
    if let Ok(cookie) = request
        && let Err(e) = cookie.check()
    {
        tracing::warn!("lyric input: {e}");
    }
}
