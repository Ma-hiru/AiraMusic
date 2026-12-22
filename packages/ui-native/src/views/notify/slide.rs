use gpui::{App, AsyncApp, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::cell::Cell;
use std::rc::Rc;
use std::time::{Duration, Instant};

// GPUI 0.3 只提供创建时的窗口坐标。移动整个面板才能让模糊背景和鼠标命中区一起离屏。
type MovePanel = Box<dyn Fn(f32)>;

pub(super) struct Slide {
    progress: Cell<f32>,
    move_panel: MovePanel,
}

impl Slide {
    pub fn new(window: &Window, cx: &App, shown: bool) -> Option<Rc<Self>> {
        let handle = HasWindowHandle::window_handle(window).ok()?.as_raw();
        Some(Rc::new(Self {
            progress: Cell::new(if shown { 1. } else { 0. }),
            move_panel: panel(handle, window, cx)?,
        }))
    }

    pub fn shown(&self) -> bool {
        self.progress.get() == 1.
    }

    // 新消息或悬停会替换当前任务，从上一次的位置继续，避免瞬移。
    // 离屏窗口没有稳定的绘制回调，只在滑动期间使用定时器。以动画起点为基准
    // 计算下一帧的截止时间，避免把窗口移动和线程调度的开销累积到每个帧间隔。
    pub async fn animate(&self, enter: bool, cx: &AsyncApp) {
        let start = self.progress.get();
        let target = if enter { 1. } else { 0. };
        if start == target {
            return;
        }
        let since = Instant::now();
        let duration = if enter { 0.34 } else { 0.28 };
        loop {
            let delta = since.elapsed().as_secs_f32() / duration;
            let t = if enter {
                (start + delta).min(1.)
            } else {
                (start - delta).max(0.)
            };
            self.progress.set(t);
            (self.move_panel)(t);
            if t == target {
                break;
            }
            let tick = Duration::from_nanos(1_000_000_000 / 165);
            let elapsed = since.elapsed();
            let next = tick * ((elapsed.as_nanos() / tick.as_nanos()) as u32 + 1);
            cx.background_executor()
                .timer(next.saturating_sub(elapsed))
                .await;
        }
    }
}

/// 用窗口可移动范围归一化，左右各占三分之一，中间区域按上下半屏划分。
/// 两个矩形必须同属一个坐标系。AppKit 原点在左下，Win32/X11 在左上，
/// 沿选中轴的较小/较大端出屏即可，不需要额外翻转 Y 或假设主屏原点为零。
#[derive(Debug, PartialEq, Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn offscreen(screen: Rect, frame: Rect) -> (f64, f64) {
    let range = (screen.w - frame.w).max(0.);
    let x = frame.x - screen.x;
    if x < range / 3. {
        (screen.x - frame.w - 12., frame.y)
    } else if x > 2. * range / 3. {
        (screen.x + screen.w + 12., frame.y)
    } else if frame.y - screen.y < (screen.h - frame.h) / 2. {
        (frame.x, screen.y - frame.h - 12.)
    } else {
        (frame.x, screen.y + screen.h + 12.)
    }
}

fn ease_out(t: f32) -> f32 {
    1. - (1. - t).powi(3)
}

#[cfg(any(target_os = "macos", test))]
fn vertical_motion(edge: f64, target: f64, t: f32) -> (f64, f64) {
    // AppKit 会钳制可见面板的位置。始终留在工作区内，沿同一条曲线反向退场，
    // 到边界时已完全透明；中途收到新歌也能从原透明度连续反向。
    let smooth = |v: f64| v * v * (3. - 2. * v);
    let t = f64::from(t);
    (
        edge + (target - edge) * smooth(t),
        smooth((1.5 * t).min(1.)),
    )
}

fn position(screen: Rect, frame: Rect) -> impl Fn(f32) -> (f64, f64) {
    let (x, y) = offscreen(screen, frame);
    move |t| {
        (
            x + (frame.x - x) * f64::from(t),
            y + (frame.y - y) * f64::from(t),
        )
    }
}

#[cfg(target_os = "macos")]
fn panel(handle: RawWindowHandle, _: &Window, _: &App) -> Option<MovePanel> {
    use objc2_app_kit::{NSView, NSWindowAnimationBehavior};

    let RawWindowHandle::AppKit(handle) = handle else {
        return None;
    };
    // SAFETY: GPUI 主线程上借用窗口的 NSView，只将其对应的强引用 NSWindow 留给动画。
    let view = unsafe { handle.ns_view.cast::<NSView>().as_ref() };
    let panel = view.window()?;
    let display = panel.screen()?;
    let screen = display.frame();
    let frame = panel.frame();
    // 避免 AppKit 的面板动画与自定义滑动叠加。
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    panel.setHidesOnDeactivate(false);
    let at = position(
        Rect {
            x: screen.origin.x,
            y: screen.origin.y,
            w: screen.size.width,
            h: screen.size.height,
        },
        Rect {
            x: frame.origin.x,
            y: frame.origin.y,
            w: frame.size.width,
            h: frame.size.height,
        },
    );
    let (_, outside_y) = at(0.);
    let vertical = outside_y != frame.origin.y;
    Some(Box::new(move |t| {
        if t == 0. {
            panel.setAlphaValue(0.);
            panel.orderOut(None);
            return;
        }
        let mut origin = frame.origin;
        let alpha = if vertical {
            let visible = display.visibleFrame();
            let edge = if outside_y > frame.origin.y {
                (visible.origin.y + visible.size.height - frame.size.height).max(frame.origin.y)
            } else {
                visible.origin.y.min(frame.origin.y)
            };
            let (y, alpha) = vertical_motion(edge, frame.origin.y, t);
            origin.y = y;
            alpha
        } else {
            (origin.x, origin.y) = at(ease_out(t));
            1.
        };
        if !panel.isVisible() {
            // orderFront 可能改变位置，先透明唤醒，再应用这一帧的位置和透明度。
            panel.setAlphaValue(0.);
            panel.orderFront(None);
        }
        panel.setFrameOrigin(origin);
        panel.setAlphaValue(alpha);
    }))
}

#[cfg(target_os = "windows")]
fn panel(handle: RawWindowHandle, _: &Window, _: &App) -> Option<MovePanel> {
    use windows_sys::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
        },
        UI::WindowsAndMessaging::{
            GetWindowRect, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
            SWP_SHOWWINDOW, SetWindowPos,
        },
    };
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
    let rect = |r: RECT| Rect {
        x: r.left.into(),
        y: r.top.into(),
        w: (r.right - r.left).into(),
        h: (r.bottom - r.top).into(),
    };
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

#[cfg(any(target_os = "linux", target_os = "freebsd"))]
fn panel(handle: RawWindowHandle, window: &Window, cx: &App) -> Option<MovePanel> {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{ConfigureWindowAux, ConnectionExt};

    let id = match handle {
        RawWindowHandle::Xcb(handle) => handle.window.get(),
        RawWindowHandle::Xlib(handle) => handle.window as u32,
        _ => return None,
    };
    let (connection, _) = x11rb::connect(None).ok()?;
    let screen = window.display(cx)?.bounds();
    let frame = window.bounds();
    let rect = |r: gpui::Bounds<gpui::Pixels>| Rect {
        x: r.left().as_f32().into(),
        y: r.top().as_f32().into(),
        w: r.size.width.as_f32().into(),
        h: r.size.height.as_f32().into(),
    };
    let at = position(rect(screen), rect(frame));
    let scale = f64::from(window.scale_factor());
    Some(Box::new(move |t| {
        let (x, y) = at(ease_out(t));
        let _ = connection.configure_window(
            id,
            &ConfigureWindowAux::new()
                .x((x * scale).round() as i32)
                .y((y * scale).round() as i32),
        );
        let _ = connection.flush();
    }))
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "freebsd"
)))]
fn panel(_: RawWindowHandle, _: &Window, _: &App) -> Option<MovePanel> {
    None
}

/// 展开时固定主卡片所在的一边，指针仍在原按钮上方。只改变真实命中区，折叠后不会有
/// 透明窗口遮挡桌面。Wayland 无法设置全局坐标，交由合成器完成尺寸调整。
pub(super) fn resize_panel(window: &mut Window, height: f32, below: bool, cx: &App) {
    let scale = window.scale_factor();
    let target = gpui::size(window.bounds().size.width, gpui::px(height));
    if let Ok(handle) = HasWindowHandle::window_handle(window) {
        match handle.as_raw() {
            #[cfg(target_os = "macos")]
            RawWindowHandle::AppKit(handle) => {
                // SAFETY: 同滑入动画，在 GPUI 主线程借用当前窗口的 NSView。
                let view = unsafe { handle.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
                if let Some(panel) = view.window() {
                    // AppKit 在 setFrame 内同步派发 windowDidResize。若此时 GPUI 仍在
                    // 借用窗口处理点击，视口和命中区无法更新。与 GPUI 的 resize 一样
                    // 延至本轮事件结束后再调整，并按展开方向固定相应的边，按钮始终停在指针下。
                    cx.foreground_executor()
                        .spawn(async move {
                            let mut frame = panel.frame();
                            if below {
                                frame.origin.y += frame.size.height - f64::from(height);
                            }
                            frame.size.height = f64::from(height);
                            panel.setFrame_display(frame, true);
                        })
                        .detach();
                    return;
                }
            }
            #[cfg(target_os = "windows")]
            RawWindowHandle::Win32(handle) => {
                use windows_sys::Win32::{Foundation::RECT, UI::WindowsAndMessaging::*};
                let hwnd = handle.hwnd.get() as *mut _;
                let mut rect = RECT::default();
                let h = (height * scale).round() as i32;
                // SAFETY: 只在本次回调内使用当前 HWND，不改变焦点和层级。
                unsafe {
                    if GetWindowRect(hwnd, &mut rect) != 0 {
                        SetWindowPos(
                            hwnd,
                            std::ptr::null_mut(),
                            rect.left,
                            if below { rect.top } else { rect.bottom - h },
                            rect.right - rect.left,
                            h,
                            SWP_NOACTIVATE | SWP_NOZORDER,
                        );
                        return;
                    }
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
                let y = ((if below {
                    window.bounds().top().as_f32()
                } else {
                    window.bounds().bottom().as_f32() - height
                }) * scale)
                    .round() as i32;
                if let Ok((conn, _)) = x11rb::connect(None) {
                    let _ = conn.configure_window(
                        id,
                        &ConfigureWindowAux::new()
                            .y(y)
                            .height((height * scale).round() as u32),
                    );
                    let _ = conn.flush();
                    return;
                }
            }
            _ => {}
        }
    }
    let _ = (scale, below, cx);
    window.resize(target);
}

#[cfg(target_os = "macos")]
pub(super) fn contains_pointer(window: &Window) -> bool {
    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return false;
    };
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
        return false;
    };
    // SAFETY: 从当前窗口在主线程借用 NSView，坐标与 frame 均为 AppKit 逻辑点。
    let view = unsafe { handle.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
    let Some(panel) = view.window() else {
        return false;
    };
    let point = panel.mouseLocationOutsideOfEventStream();
    let size = panel.frame().size;
    point.x >= 0. && point.y >= 0. && point.x < size.width && point.y < size.height
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vertical_fade_stays_inside_visible_frame() {
        for (edge, target) in [(1330., 1250.), (-900., -800.), (30., 30.)] {
            assert_eq!(vertical_motion(edge, target, 0.), (edge, 0.));
            assert_eq!(vertical_motion(edge, target, 1.), (target, 1.));
            let (mid, alpha) = vertical_motion(edge, target, 0.5);
            assert_eq!(mid, (edge + target) / 2.);
            assert!(alpha > 0. && alpha < 1.);
        }
    }
    #[test]
    fn choose_edge_and_restore_exact_landing() {
        // 故意使用带负坐标的副屏，并覆盖两个坐标轴的非零偏移。
        let screen = Rect {
            x: -1500.,
            y: 100.,
            w: 1500.,
            h: 900.,
        };
        for (x, y, outside) in [
            (-356., 900., (12., 900.)),
            (-1480., 120., (-1848., 120.)),
            (-900., 120., (-900., 8.)),
            (-850., 870., (-850., 1012.)),
        ] {
            let at = position(
                screen,
                Rect {
                    x,
                    y,
                    w: 336.,
                    h: 80.,
                },
            );
            assert_eq!(at(0.), outside);
            assert_eq!(at(1.), (x, y));
            assert_eq!(at(0.5), ((x + outside.0) / 2., (y + outside.1) / 2.));
        }
    }
}
