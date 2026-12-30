use super::icon::{Icon, icon};
use crate::components::image_button::{ImageButton, ImageButtonBuilder};
use gpui::{
    AbsoluteLength, AppContext, ClickEvent, Context, Entity, InteractiveElement, IntoElement,
    ParentElement, Render, StatefulInteractiveElement, Window, div, rems,
};

type OnClick = Box<dyn Fn(&ClickEvent, &mut Window, &Context<CloseButton>)>;

pub struct CloseButton {
    icon: Entity<ImageButton>,
    on_click: Option<OnClick>,
}
impl CloseButton {
    pub fn new(cx: &mut Context<Self>, size: Option<AbsoluteLength>) -> Self {
        Self {
            icon: cx.new(|_| {
                ImageButton::new(
                    "close",
                    ImageButtonBuilder::svg(|| icon(Icon::Close, false)),
                    size.unwrap_or(rems(1.).into()),
                    size.unwrap_or(rems(1.).into()),
                )
                .with_hovered_opacity(0.5)
                .with_activated_scale(0.95)
            }),
            on_click: None,
        }
    }

    pub fn with_on_click(
        mut self,
        on_click: impl Fn(&ClickEvent, &mut Window, &Context<Self>) + 'static,
    ) -> Self {
        self.on_click = Some(Box::new(on_click));
        self
    }
}
impl Render for CloseButton {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("close")
            .on_click(cx.listener(|this, event, app, cx| {
                if let Some(on_click) = &this.on_click {
                    on_click(event, app, cx);
                }
            }))
            .child(self.icon.clone())
    }
}
