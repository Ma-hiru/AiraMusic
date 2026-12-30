mod placement;
use gpui::{App, Div, Hsla, MouseDownEvent, Styled, Window, WindowBackgroundAppearance, div, px};
pub use placement::{fit_origin, keep_visible, place};

#[cfg(any(target_os = "linux", target_os = "freebsd"))]
mod x11;
#[cfg(any(target_os = "linux", target_os = "freebsd"))]
pub(crate) use x11::windowing;

/// 原生毛玻璃必须与系统圆角一起使用，否则 GPUI 内容之外仍能看到矩形模糊区域。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PanelSurface {
    Glass,
    Tinted,
}

impl PanelSurface {
    pub fn initial_background() -> WindowBackgroundAppearance {
        if cfg!(any(target_os = "macos", target_os = "windows")) {
            // GPUI 0.3 在 AppKit 上使用 NSVisualEffectView，在 Win32 上使用 Acrylic。
            WindowBackgroundAppearance::Blurred
        } else {
            WindowBackgroundAppearance::Transparent
        }
    }

    /// 窗口创建后、首次绘制前执行一次。原生能力按窗口判断，主题色仍随渲染更新。
    pub fn new(window: &Window) -> Self {
        #[cfg(target_os = "windows")]
        let native = request_round_corners(window);
        #[cfg(not(target_os = "windows"))]
        let native = cfg!(target_os = "macos");

        if native {
            Self::Glass
        } else {
            if Self::initial_background() == WindowBackgroundAppearance::Blurred {
                window.set_background_appearance(WindowBackgroundAppearance::Transparent);
            }
            Self::Tinted
        }
    }

    pub fn root(self, color: Hsla) -> Div {
        let panel = div().size_full().overflow_hidden();
        match self {
            Self::Glass => panel.bg(color.opacity(0.80)),
            // 无模糊时提高底色不透明度，避免桌面文字干扰歌词和歌名。
            Self::Tinted => panel.rounded(px(12.)).bg(color.opacity(0.93)),
        }
    }
}

#[cfg(target_os = "windows")]
fn request_round_corners(window: &Window) -> bool {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
    };

    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return false;
    };
    let RawWindowHandle::Win32(handle) = handle.as_raw() else {
        return false;
    };
    let preference = DWMWCP_ROUND;
    // SAFETY: HWND 仅在 GPUI 窗口所属线程同步使用。DWM 按枚举的实际字节数读取局部值。
    // 旧版 Windows 不支持此属性，直接根据 HRESULT 回退，无需推断系统版本。
    let result = unsafe {
        DwmSetWindowAttribute(
            handle.hwnd.get() as _,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            std::ptr::from_ref(&preference).cast(),
            std::mem::size_of_val(&preference) as u32,
        )
    };
    result >= 0
}

pub fn activate_panel(window: &mut Window, cx: &mut App) {
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    if let Some(id) = x11::window_id(window) {
        if let Err(err) = x11::activate(id, window) {
            tracing::warn!("focus panel: {err}");
        } else {
            return;
        }
    }
    cx.activate(true);
    window.activate_window();
}

pub fn is_active(window: &Window) -> bool {
    if window.is_window_active() {
        return true;
    }
    // X11 切换到弹窗时可能先收到临时的 FocusOut，确认焦点确实离开后再关窗。
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    if let Some(id) = x11::window_id(window) {
        return x11::focused(id).unwrap_or(false);
    }
    false
}

/// 保存与下次开窗相同坐标系的矩形。Win32 的 bounds() 是客户区，
/// GPUI 创建窗口时还会扣除半个边框，直接复用会让面板每次重开都向上偏移。
pub fn restore_bounds(window: &Window) -> gpui::Bounds<gpui::Pixels> {
    #[cfg(target_os = "windows")]
    return window.window_bounds().get_bounds();
    #[cfg(not(target_os = "windows"))]
    window.bounds()
}

pub fn drag_handle(handle: Div) -> Div {
    // GPUI 的 Win32 后端通过 WM_NCHITTEST 处理拖动，start_window_move 是空实现。
    #[cfg(target_os = "windows")]
    {
        use gpui::{InteractiveElement, WindowControlArea};
        handle.window_control_area(WindowControlArea::Drag)
    }
    #[cfg(not(target_os = "windows"))]
    handle
}

pub fn start_move(event: &MouseDownEvent, window: &Window, cx: &App) {
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    if let Some(id) = x11::window_id(window) {
        x11::start_move(id, event, window, cx);
        return;
    }
    let _ = (event, cx);
    window.start_window_move();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glass_leaves_clipping_to_the_platform_and_tint_rounds_all_corners() {
        let color: Hsla = gpui::rgb(0x30425b).into();
        let mut glass = PanelSurface::Glass.root(color);
        let mut tinted = PanelSurface::Tinted.root(color);
        assert_eq!(glass.style().background, Some(color.opacity(0.80).into()));
        assert_eq!(tinted.style().background, Some(color.opacity(0.93).into()));
        for (panel, radius) in [(&mut glass, None), (&mut tinted, Some(px(12.).into()))] {
            let corners = &panel.style().corner_radii;
            assert_eq!(corners.top_left, radius);
            assert_eq!(corners.top_right, radius);
            assert_eq!(corners.bottom_left, radius);
            assert_eq!(corners.bottom_right, radius);
        }
    }
}
