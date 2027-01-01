// 锁定时只保留解锁按钮所在的角。X11 和 Wayland 支持设置窗口输入区域，
// AppKit 与 Win32 在锁定期间按低频系统指针位置切换整窗穿透。
use gpui::{Bounds, Pixels, Window};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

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
pub fn apply(win: &Window, button: Option<Bounds<Pixels>>) -> anyhow::Result<()> {
    use x11rb::protocol::{
        shape::{self, SK, SO},
        xproto::{ClipOrdering, Rectangle},
    };
    let Some(id) = crate::libs::panel::window_id(win) else {
        win.set_input_region(button.as_ref().map(std::slice::from_ref));
        return Ok(());
    };
    let (conn, _) = x11rb::connect(None)?;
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
    request?.check()?;
    Ok(())
}

// XWayland 中，指针进入原生 Wayland 应用后，QueryPointer 的坐标可能停留在离开前。
// 即使拿到了 X11 窗口句柄也不能据此隐藏唯一的解锁入口。
#[cfg(any(target_os = "linux", target_os = "freebsd"))]
pub fn watch(win: &Window, cx: &mut gpui::Context<super::Panel>) -> Option<gpui::Task<()>> {
    use super::Body;
    use x11rb::protocol::xproto::ConnectionExt;

    let id = crate::libs::panel::window_id(win)?;
    if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|s| !s.is_empty())
        || std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland")
    {
        return None;
    }

    // 坐标相对窗口左上角且为物理像素。窗口位置或缩放变化时外层会重建监听。
    let size = win.viewport_size();
    let scale = win.scale_factor();
    let executor = cx.background_executor().clone();
    let (tx, rx) = async_channel::bounded(1);
    // 复用一条独立连接，阻塞的 X11 往返留在后台，只在指针进出窗口时唤醒 UI。
    let reader = cx.background_executor().spawn(async move {
        let Ok((conn, _)) = x11rb::connect(None) else {
            return;
        };
        let mut last = None;
        while let Ok(query) = conn.query_pointer(id) {
            let Ok(p) = query.reply() else { break };
            let inside = p.same_screen
                && p.win_x >= 0
                && p.win_y >= 0
                && f32::from(p.win_x) < size.width.as_f32() * scale
                && f32::from(p.win_y) < size.height.as_f32() * scale;
            if last != Some(inside) && tx.send(inside).await.is_err() {
                break;
            }
            last = Some(inside);
            executor.timer(std::time::Duration::from_millis(55)).await;
        }
    });
    Some(cx.spawn(async move |weak, cx| {
        // 解锁或关闭时随外层任务一起取消。连接异常退出时退回常驻小锁。
        let _reader = reader;
        loop {
            let inside = rx.recv().await;
            let result = weak.update(cx, |this, cx| {
                if let Body::Lyric(d) = &mut this.body {
                    d.show_unlock = inside.unwrap_or(false);
                    if inside.is_err() {
                        d.watch = None;
                    }
                    cx.notify();
                }
            });
            if result.is_err() || inside.is_err() {
                break;
            }
        }
    }))
}
