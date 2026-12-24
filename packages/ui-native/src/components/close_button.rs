use crate::components::image_button::{ImageButton, ImageButtonBuilder};
use gpui::{
    AbsoluteLength, AppContext, ClickEvent, Context, Entity, InteractiveElement, IntoElement,
    ParentElement, Render, StatefulInteractiveElement, Styled, Window, div, rems, svg, white,
};

pub struct CloseButton {
    icon: Entity<ImageButton>,
    on_click: Option<Box<dyn Fn(&ClickEvent, &mut Window, &Context<Self>) + 'static>>,
}
impl CloseButton {
    pub fn new(cx: &mut Context<Self>, size: Option<AbsoluteLength>) -> Self {
        Self {
            icon: cx.new(|_| {
                ImageButton::new(
                    "close",
                    ImageButtonBuilder::svg(|| {
                        svg().text_color(white()).data(
                            br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
    <path d="M3 3 L13 13 M13 3 L3 13"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        fill="none"
    />
</svg>"#,
                        )
                    }),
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
