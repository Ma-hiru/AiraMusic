use gpui::{App, Bounds, Pixels, Point, Size, Window, point};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// 尺寸与锚点由各类窗口决定，在目标显示器的逻辑坐标内约束左上角。
/// 副屏原点可以为负；极小工作区容不下整个窗口时优先保证左上角可见。
pub fn fit_origin(
    area: Bounds<Pixels>,
    origin: Point<Pixels>,
    size: Size<Pixels>,
) -> Bounds<Pixels> {
    Bounds::new(
        point(
            origin
                .x
                .clamp(area.left(), (area.right() - size.width).max(area.left())),
            origin
                .y
                .clamp(area.top(), (area.bottom() - size.height).max(area.top())),
        ),
        size,
    )
}

pub fn keep_visible(win: &Window) {
    #[cfg(target_os = "macos")]
    if let Ok(handle) = HasWindowHandle::window_handle(win)
        && let RawWindowHandle::AppKit(h) = handle.as_raw()
    {
        // SAFETY: 当前窗口所属的 AppKit 主线程，NSView 只在本次回调中借用。
        let view = unsafe { h.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
        if let Some(panel) = view.window() {
            panel.setHidesOnDeactivate(false);
        }
    }
    let _ = win;
}

pub fn place(win: &mut Window, cx: &App, target: Bounds<Pixels>) {
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    let _ = cx;
    #[cfg(target_os = "macos")]
    let current = win.bounds();
    // 交还 GPUI 当前窗口后才调用同步派发 resize 的系统 API。
    #[cfg(target_os = "windows")]
    {
        let requested = target.size;
        win.spawn(cx, async move |cx| {
            use windows_sys::Win32::{
                Foundation::RECT,
                Graphics::Gdi::{
                    GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
                },
                UI::WindowsAndMessaging::*,
            };
            let Ok(Some((hwnd, scale))) = cx.update(|w, _| {
                let RawWindowHandle::Win32(raw) = HasWindowHandle::window_handle(w).ok()?.as_raw()
                else {
                    return None;
                };
                Some((raw.hwnd.get() as *mut std::ffi::c_void, w.scale_factor()))
            }) else {
                return;
            };
            // SAFETY: 在前台重新获得的 HWND，仅在此任务下一次挂起之前使用。
            unsafe {
                let mut frame = RECT::default();
                let mut client = RECT::default();
                let mut monitor = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetWindowRect(hwnd, &mut frame) == 0
                    || GetClientRect(hwnd, &mut client) == 0
                    || GetMonitorInfoW(
                        MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST),
                        &mut monitor,
                    ) == 0
                {
                    return;
                }
                let w = (requested.width.as_f32() * scale).round() as i32 + frame.right
                    - frame.left
                    - client.right;
                let h = (requested.height.as_f32() * scale).round() as i32 + frame.bottom
                    - frame.top
                    - client.bottom;
                let area = monitor.rcWork;
                let x = frame.left.min(area.right - w).max(area.left);
                let y = frame.top.min(area.bottom - h).max(area.top);
                SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE);
            }
        })
        .detach();
    }
    #[cfg(not(target_os = "windows"))]
    if let Ok(handle) = HasWindowHandle::window_handle(win) {
        match handle.as_raw() {
            #[cfg(target_os = "macos")]
            RawWindowHandle::AppKit(h) => {
                // SAFETY: AppKit 主线程取出受管理的 NSWindow 再延迟调整，固定左上角。
                let view = unsafe { h.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
                if let Some(panel) = view.window() {
                    cx.foreground_executor()
                        .spawn(async move {
                            let mut frame = panel.frame();
                            frame.origin.x += f64::from((target.left() - current.left()).as_f32());
                            frame.origin.y += frame.size.height
                                - f64::from(target.size.height.as_f32())
                                - f64::from((target.top() - current.top()).as_f32());
                            frame.size.width = f64::from(target.size.width.as_f32());
                            frame.size.height = f64::from(target.size.height.as_f32());
                            panel.setFrame_display(frame, true);
                        })
                        .detach();
                    return;
                }
            }
            #[cfg(any(target_os = "linux", target_os = "freebsd"))]
            raw @ (RawWindowHandle::Xcb(_) | RawWindowHandle::Xlib(_)) => {
                use x11rb::{
                    connection::Connection,
                    protocol::xproto::{ConfigureWindowAux, ConnectionExt},
                };
                let id = match raw {
                    RawWindowHandle::Xcb(h) => h.window.get(),
                    RawWindowHandle::Xlib(h) => h.window as u32,
                    _ => unreachable!(),
                };
                let s = win.scale_factor();
                if let Ok((conn, _)) = x11rb::connect(None) {
                    let cfg = ConfigureWindowAux::new()
                        .x((target.left().as_f32() * s).round() as i32)
                        .y((target.top().as_f32() * s).round() as i32)
                        .width((target.size.width.as_f32() * s).round() as u32)
                        .height((target.size.height.as_f32() * s).round() as u32);
                    if conn.configure_window(id, &cfg).is_ok() && conn.flush().is_ok() {
                        return;
                    }
                }
            }
            _ => {}
        }
    }
    #[cfg(not(target_os = "windows"))]
    win.resize(target.size);
}
