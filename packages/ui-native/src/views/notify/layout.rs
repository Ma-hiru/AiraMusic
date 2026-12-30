use crate::components::close_button::CloseButton;
use crate::components::logo::Logo;
use crate::libs::panel::PanelSurface;
use crate::state::GlobalState;
use crate::views::notify::notify_view::NotifyView;
use gpui::{
    AppContext, Context, Entity, InteractiveElement, IntoElement, ParentElement, Render, Styled,
    Window, div, px, rems,
};

pub(super) const ACTION_WIDTH: f32 = 46.;

pub struct NotifyLayout {
    surface: PanelSurface,
    notify_page: Entity<NotifyView>,
    logo: Entity<Logo>,
    close: Entity<CloseButton>,
}
impl NotifyLayout {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let surface = PanelSurface::new(window);
        let notify_page = cx.new(|cx| NotifyView::new(window, cx));
        cx.observe(&notify_page, |_, _, cx| cx.notify()).detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        Self {
            surface,
            notify_page,
            logo: cx.new(|cx| Logo::new(window.scale_factor(), cx)),
            close: cx.new(|cx| {
                CloseButton::new(cx, Some(rems(0.9).into()))
                    .with_on_click(|_e, win, _cx| win.remove_window())
            }),
        }
    }
}
impl Render for NotifyLayout {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.surface
            .root(GlobalState::colors(cx).popover)
            .id("notify-window")
            .on_mouse_move(cx.listener(|this, _, window, cx| {
                this.notify_page
                    .update(cx, |page, cx| page.enter(window, cx));
            }))
            // 鼠标跨过边缘后未必再有 MouseMove。Win32 只改变窗口悬停标记，
            // 由 NotifyView 在 GPUI 刷新时处理；其他平台直接监听离窗事件。
            .child(
                gpui::canvas(|_, _, _| {}, {
                    let page = self.notify_page.downgrade();
                    move |_, _, window, _| {
                        window.on_mouse_event::<gpui::MouseExitEvent>(
                            move |_, phase, window, cx| {
                                if phase == gpui::DispatchPhase::Capture {
                                    let _ = page.update(cx, |page, cx| page.leave(window, cx));
                                }
                            },
                        );
                    }
                })
                .absolute()
                .inset_0(),
            )
            .relative()
            .child(self.notify_page.clone())
            .child(
                div()
                    .absolute()
                    .right(px(10.))
                    .top(self.notify_page.read(cx).header_top(window) + px(5.))
                    .w(px(ACTION_WIDTH))
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .child(self.logo.clone())
                    .child(self.close.clone()),
            )
    }
}
