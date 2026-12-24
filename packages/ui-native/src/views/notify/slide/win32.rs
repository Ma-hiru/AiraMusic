use super::{MovePanel, Rect, ease_out, fit_client, position};
use gpui::{App, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{
        GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow, ScreenToClient,
    },
    UI::WindowsAndMessaging::{
        GetClientRect, GetCursorPos, GetWindowRect, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOSIZE,
        SWP_NOZORDER, SWP_SHOWWINDOW, SetWindowPos,
    },
};

fn rect(r: RECT) -> Rect {
    Rect {
        x: r.left.into(),
        y: r.top.into(),
        w: (r.right - r.left).into(),
        h: (r.bottom - r.top).into(),
    }
}

fn hwnd(window: &Window) -> Option<HWND> {
    match HasWindowHandle::window_handle(window).ok()?.as_raw() {
        RawWindowHandle::Win32(handle) => Some(handle.hwnd.get() as HWND),
        _ => None,
    }
}

pub(in crate::views::notify) fn contains_pointer(window: &Window) -> bool {
    let Some(hwnd) = hwnd(window) else {
        return false;
    };
    let mut point = POINT::default();
    let mut client = RECT::default();
    // SAFETY: 在所属线程用当前光标位置复核，避免调整窗口或跨过拖动区时误收起。
    unsafe {
        GetCursorPos(&mut point) != 0
            && ScreenToClient(hwnd, &mut point) != 0
            && GetClientRect(hwnd, &mut client) != 0
            && (client.left..client.right).contains(&point.x)
            && (client.top..client.bottom).contains(&point.y)
    }
}

pub(super) fn resize(window: &Window, height: f32, below: bool, cx: &App) {
    // SetWindowPos 同步派发 WM_SIZE 和 WM_MOVE。等点击回调归还 GPUI 窗口，
    // 并在 update 之外调用，确保渲染视口、布局和鼠标命中区域一起更新。
    window
        .spawn(cx, async move |cx| {
            let Ok((Some(hwnd), scale)) = cx.update(|win, _| (hwnd(win), win.scale_factor()))
            else {
                return;
            };
            let mut frame = RECT::default();
            let mut client = RECT::default();
            // SAFETY: 已在前台任务中重新取得存活窗口的 HWND，使用期间不跨越 await。
            unsafe {
                if GetWindowRect(hwnd, &mut frame) == 0 || GetClientRect(hwnd, &mut client) == 0 {
                    return;
                }
                let frame = rect(frame);
                let target = fit_client(frame, rect(client), scale, height, below);
                if target != frame
                    && SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        target.x as i32,
                        target.y as i32,
                        target.w as i32,
                        target.h as i32,
                        SWP_NOACTIVATE | SWP_NOZORDER,
                    ) == 0
                {
                    tracing::warn!("resize notify: {}", std::io::Error::last_os_error());
                }
            }
        })
        .detach();
}

pub(super) fn panel(handle: RawWindowHandle, _: &Window, _: &App) -> Option<MovePanel> {
    let RawWindowHandle::Win32(handle) = handle else {
        return None;
    };
    let hwnd = handle.hwnd.get() as *mut _;
    let mut frame = RECT::default();
    let mut monitor = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: HWND 来自当前 GPUI 窗口，查询和移动都在该窗口的主线程上完成。
    unsafe {
        let display = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if GetWindowRect(hwnd, &mut frame) == 0 || GetMonitorInfoW(display, &mut monitor) == 0 {
            return None;
        }
    }
    let screen = monitor.rcMonitor;
    let at = position(rect(screen), rect(frame));
    Some(Box::new(move |t| {
        let (x, y) = at(ease_out(t));
        let visibility = if t == 0. {
            SWP_HIDEWINDOW
        } else {
            SWP_SHOWWINDOW
        };
        // SAFETY: 任务由窗口内的 NotifyView 持有，销毁时一并取消。
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                x.round() as i32,
                y.round() as i32,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | visibility,
            );
        }
    }))
}
