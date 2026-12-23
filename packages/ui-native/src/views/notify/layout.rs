use crate::components::close_button::CloseButton;
use crate::components::logo::Logo;
use crate::libs::panel::PanelSurface;
use crate::state::GlobalState;
use crate::views::notify::notify_view::NotifyView;
use gpui::prelude::FluentBuilder;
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
        let notify_page = cx.new(|cx| NotifyView::new(window, cx));
        cx.observe(&notify_page, |_, _, cx| cx.notify()).detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        Self {
            surface: PanelSurface::new(window),
            notify_page,
            logo: cx.new(Logo::new),
            close: cx.new(|cx| {
                CloseButton::new(cx, Some(rems(0.9).into()))
                    .with_on_click(|_e, win, _cx| win.remove_window())
            }),
        }
    }
}
impl Render for NotifyLayout {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.surface
            .root(GlobalState::colors(cx).popover)
            .id("notify-window")
            .on_mouse_move(cx.listener(|this, _, window, cx| {
                this.notify_page
                    .update(cx, |page, cx| page.enter(window, cx));
            }))
            // on_hover 只能可靠感知同一窗口内的命中变化。直接监听平台的离窗
            // 事件，避免光标跨过边缘后再也没有 MouseMove，导致倒计时永久暂停。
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
                    .map(|d| {
                        if self.notify_page.read(cx).expanded_below() {
                            d.top(px(5.))
                        } else {
                            d.bottom(px(51.))
                        }
                    })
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
