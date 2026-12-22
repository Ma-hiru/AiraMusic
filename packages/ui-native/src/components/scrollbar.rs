use gpui::{prelude::*, *};
use std::{cell::Cell, rc::Rc};

#[derive(Clone, Copy)]
struct Thumb {
    top: f32,
    height: f32,
    travel: f32,
    max_scroll: f32,
}
impl Thumb {
    fn new(viewport: f32, max_scroll: f32, offset: f32) -> Option<Self> {
        if max_scroll <= 0. || viewport <= 0. {
            return None;
        }
        let height = (viewport * viewport / (viewport + max_scroll))
            .max(28.)
            .min(viewport * 0.9);
        let travel = viewport - height;
        Some(Self {
            top: travel * (-offset / max_scroll).clamp(0., 1.),
            height,
            travel,
            max_scroll,
        })
    }

    fn offset(self, top: f32) -> f32 {
        -self.max_scroll * (top / self.travel).clamp(0., 1.)
    }
}

#[derive(Default)]
pub struct VerticalScrollbar {
    // 拖动过程中保留按下位置相对滑块上沿的距离。真实滚动偏移始终由列表持有。
    grab: Rc<Cell<Option<f32>>>,
}
impl VerticalScrollbar {
    pub fn dragging(&self) -> bool {
        self.grab.get().is_some()
    }
    pub fn render(&self, handle: ScrollHandle, color: Hsla) -> impl IntoElement {
        let grab = self.grab.clone();
        canvas(
            |bounds, win, _| win.insert_hitbox(bounds, HitboxBehavior::Normal),
            move |bounds, hitbox, win, _| {
                // 列表完成本帧布局后再读范围，搜索、键盘定位和滚轮都能在同一帧更新滑块。
                let Some(thumb) = Thumb::new(
                    bounds.size.height.as_f32(),
                    handle.max_offset().y.as_f32(),
                    handle.offset().y.as_f32(),
                ) else {
                    grab.set(None);
                    return;
                };
                let dragging = grab.get().is_some();
                win.set_cursor_style(
                    if dragging {
                        CursorStyle::ClosedHand
                    } else {
                        CursorStyle::OpenHand
                    },
                    &hitbox,
                );
                let rect = Bounds::new(
                    point(bounds.left() + px(3.), bounds.top() + px(thumb.top)),
                    size(px(5.), px(thumb.height)),
                );
                win.paint_quad(
                    fill(rect, color.opacity(if dragging { 0.9 } else { 0.48 }))
                        .corner_radii(px(3.)),
                );
                let scroll = move |top: f32, win: &mut Window| {
                    handle.set_offset(point(handle.offset().x, px(thumb.offset(top))));
                    win.refresh();
                };
                let press = grab.clone();
                let jump = scroll.clone();
                win.on_mouse_event(move |e: &MouseDownEvent, phase, win, cx| {
                    if !phase.capture()
                        || e.button != MouseButton::Left
                        || !bounds.contains(&e.position)
                    {
                        return;
                    }
                    let y = (e.position.y - bounds.top()).as_f32();
                    let local = y - thumb.top;
                    if (0.0..=thumb.height).contains(&local) {
                        press.set(Some(local));
                        win.refresh();
                    } else {
                        press.set(Some(thumb.height / 2.));
                        jump(y - thumb.height / 2., win);
                    }
                    win.prevent_default();
                    cx.stop_propagation();
                });
                // 在整个窗口捕获移动与释放，允许鼠标拖出窄轨道，避免松手时点到歌曲。
                let drag = grab.clone();
                win.on_mouse_event(move |e: &MouseMoveEvent, phase, win, cx| {
                    if phase.capture()
                        && let Some(local) = drag.get()
                    {
                        if e.pressed_button == Some(MouseButton::Left) {
                            scroll((e.position.y - bounds.top()).as_f32() - local, win);
                            cx.stop_propagation();
                        } else {
                            drag.set(None);
                            win.refresh();
                        }
                    }
                });
                win.on_mouse_event(move |e: &MouseUpEvent, phase, win, cx| {
                    if phase.capture() && e.button == MouseButton::Left && grab.take().is_some() {
                        win.refresh();
                        cx.stop_propagation();
                    }
                });
            },
        )
        .absolute()
        .right_0()
        .top_0()
        .h_full()
        .w(px(11.))
    }
}

#[cfg(test)]
mod tests {
    use super::Thumb;
    #[test]
    fn thumb_follows_list_and_clamps_drag() {
        assert!(Thumb::new(320., 0., 0.).is_none());
        let thumb = Thumb::new(320., 320., -160.).unwrap();
        assert_eq!((thumb.height, thumb.top), (160., 80.));
        assert_eq!(thumb.offset(thumb.top), -160.);
        let thumb = Thumb::new(320., 64000., -64000.).unwrap();
        assert_eq!(thumb.height, 28.);
        assert_eq!(thumb.top, 292.);
        assert_eq!(thumb.offset(360.), -64000.);
        assert_eq!(thumb.offset(-80.), 0.);
    }
}
