use gpui::{App, GraphicalEnvironment, MouseDownEvent, Window, WindowingRequest};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::time::Duration;
use x11rb::{
    CURRENT_TIME,
    connection::Connection,
    protocol::xproto::{ConfigureWindowAux, ConnectionExt, InputFocus, KeyButMask, StackMode},
};

pub(crate) fn windowing() -> WindowingRequest {
    let mut env = GraphicalEnvironment::detect();
    // xdg_toplevel 不提供屏幕绝对坐标。只在辅助进程中优先使用可连接的
    // XWayland，保留 Electron 的原生 Wayland 与全局快捷键授权流程。
    if env.wayland_display.is_some()
        && env.x11_display.as_ref().is_some_and(|s| !s.is_empty())
        && x11rb::connect(None).is_ok()
    {
        env.wayland_display = None;
    }
    WindowingRequest::Windowed(env)
}

pub(super) fn window_id(window: &Window) -> Option<u32> {
    match HasWindowHandle::window_handle(window).ok()?.as_raw() {
        RawWindowHandle::Xcb(handle) => Some(handle.window.get()),
        RawWindowHandle::Xlib(handle) => Some(handle.window as u32),
        _ => None,
    }
}

// GPUI 的 X11 PopUp 使用 override_redirect，窗口管理器不会处理
// _NET_ACTIVE_WINDOW 和 _NET_WM_MOVERESIZE，需由本进程管理焦点与拖动。
pub(super) fn activate(id: u32, window: &Window) -> anyhow::Result<()> {
    let (conn, _) = x11rb::connect(None)?;
    // GPUI 0.3 的 X11 CreateWindow 在物理 X 坐标上额外加了 2。按逻辑落点
    // 重新定位，避免每次记录、重开时偏移量累加。
    let origin = window.bounds().origin;
    let scale = window.scale_factor();
    conn.configure_window(
        id,
        &ConfigureWindowAux::new()
            .x((origin.x.as_f32() * scale).round() as i32)
            .y((origin.y.as_f32() * scale).round() as i32)
            .stack_mode(StackMode::ABOVE),
    )?;
    conn.set_input_focus(InputFocus::POINTER_ROOT, id, CURRENT_TIME)?
        .check()?;
    Ok(())
}

pub(super) fn focused(id: u32) -> anyhow::Result<bool> {
    let (conn, _) = x11rb::connect(None)?;
    Ok(conn.get_input_focus()?.reply()?.focus == id)
}

pub(super) fn start_move(id: u32, event: &MouseDownEvent, window: &Window, cx: &App) {
    let scale = window.scale_factor();
    let dx = (event.position.x.as_f32() * scale).round() as i32;
    let dy = (event.position.y.as_f32() * scale).round() as i32;
    let executor = cx.background_executor().clone();
    // 鼠标可能在两帧之间移出小窗口。仅按下期间读取根窗口坐标，避免用延迟
    // 到达的 ConfigureNotify 反推位置导致抖动。窗口关闭后查询会返回 BadWindow。
    cx.background_executor()
        .spawn(async move {
            let Ok((conn, _)) = x11rb::connect(None) else {
                return;
            };
            let mut last = None;
            while let Ok(query) = conn.query_pointer(id) {
                let Ok(pointer) = query.reply() else { break };
                if !pointer.same_screen {
                    break;
                }
                let pos = (
                    i32::from(pointer.root_x) - dx,
                    i32::from(pointer.root_y) - dy,
                );
                if last != Some(pos) {
                    let bounds = ConfigureWindowAux::new().x(pos.0).y(pos.1);
                    if conn.configure_window(id, &bounds).is_err() || conn.flush().is_err() {
                        break;
                    }
                    last = Some(pos);
                }
                if !pointer.mask.contains(KeyButMask::BUTTON1) {
                    break;
                }
                executor.timer(Duration::from_millis(8)).await;
            }
        })
        .detach();
}
