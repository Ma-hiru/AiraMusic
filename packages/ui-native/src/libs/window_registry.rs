use gpui::{
    AnyWindowHandle, App, Entity, Global, Render, Task, Window, WindowHandle, WindowOptions,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Copy, Clone, PartialOrd, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum WindowRole {
    Notify,
    Spotlight,
    Radio,
    Mini,
    DesktopLyric,
    Tray,
    Osd,
    #[default]
    None,
}

#[cfg(target_os = "windows")]
static STARTUP_SHOW_CONSUMED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[derive(Default)]
pub struct WindowRegistry {
    windows: HashMap<WindowRole, AnyWindowHandle>,
}
impl WindowRegistry {
    pub fn create_window<V: Render>(
        cx: &mut App,
        role: WindowRole,
        options: WindowOptions,
        build_root_view: impl FnOnce(&mut Window, &mut App) -> Entity<V> + 'static,
    ) -> Task<anyhow::Result<WindowHandle<V>>> {
        let show = options.show;
        cx.open_window(options, move |win, cx| {
            // 原生辅助进程以 windowsHide: true 启动，Windows 只会把进程的第一次
            // 显示调用按 STARTUPINFO 的 SW_HIDE 处理。GPUI 只用 SetWindowPlacement
            // 显示窗口且不会补 ShowWindow，首个可见窗口会一直隐藏。这里只对进程
            // 第一个可见窗口补两次 ShowWindow；之后的窗口沿用 GPUI 原有行为。
            #[cfg(target_os = "windows")]
            if show && !STARTUP_SHOW_CONSUMED.load(std::sync::atomic::Ordering::Relaxed) {
                use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                use windows_sys::Win32::UI::WindowsAndMessaging::{SW_SHOWNOACTIVATE, ShowWindow};
                if let Ok(handle) = HasWindowHandle::window_handle(win)
                    && let RawWindowHandle::Win32(h) = handle.as_raw()
                {
                    let hwnd = h.hwnd.get() as *mut std::ffi::c_void;
                    // SAFETY: 当前窗口的 HWND，在窗口构建回调所属的线程同步使用。
                    unsafe {
                        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    }
                    STARTUP_SHOW_CONSUMED.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
            let _ = show;

            let registry = Self::from_global(cx);
            let handle = win.window_handle();

            registry
                .windows
                .insert(role, handle)
                .map(|old_window_handle| {
                    old_window_handle.update(cx, |_, win, _| win.remove_window())
                });

            build_root_view(win, cx)
        })
    }

    pub fn create<V: Render>(
        &mut self,
        cx: &mut App,
        role: WindowRole,
        options: WindowOptions,
        build_root_view: impl FnOnce(&mut Window, &mut App) -> Entity<V> + 'static,
    ) -> Task<anyhow::Result<WindowHandle<V>>> {
        Self::create_window(cx, role, options, build_root_view)
    }

    /// Spotlight 和 OSD 都是短生命周期窗口。进程只注册一份关闭监听，
    /// 用窗口 ID 匹配，避免旧窗口的异步回调误删同角色的新窗口。
    pub fn init(cx: &mut App) {
        cx.set_global(Self::default());
        cx.on_window_closed(|cx, id| {
            let registry = Self::from_global(cx);
            let role = registry
                .windows
                .iter()
                .find_map(|(role, handle)| (handle.window_id() == id).then_some(*role));
            if let Some(role) = role {
                registry.windows.remove(&role);
                if role == WindowRole::None {
                    cx.quit();
                }
            }
        })
        .detach();
    }

    pub fn has(&self, role: WindowRole) -> bool {
        self.windows.contains_key(&role)
    }

    pub fn from_global(cx: &mut App) -> &mut WindowRegistry {
        cx.global_mut::<WindowRegistry>()
    }

    pub fn get_handle(&self, role: WindowRole) -> Option<AnyWindowHandle> {
        self.windows.get(&role).copied()
    }

    pub fn get_handle_by_role(cx: &mut App, role: WindowRole) -> Option<AnyWindowHandle> {
        Self::from_global(cx).get_handle(role)
    }

    pub fn get_role(&self, handle: &AnyWindowHandle) -> Option<WindowRole> {
        self.windows
            .iter()
            .find(|(_, v)| v.window_id() == handle.window_id())
            .map(|(k, _)| k)
            .copied()
    }

    pub fn get_role_by_handle(cx: &mut App, handle: &AnyWindowHandle) -> Option<WindowRole> {
        Self::from_global(cx).get_role(handle)
    }

    pub fn close(&self, cx: &mut App, role: WindowRole) {
        self.get_handle(role)
            .and_then(|handle| handle.update(cx, |_, win, _| win.remove_window()).ok());
        if role == WindowRole::default() {
            cx.quit();
        }
    }
}
impl Global for WindowRegistry {}
