use crate::components::image_button::{ImageButton, ImageButtonBuilder};
use gpui::{
    AppContext, Context, Entity, Image, ImageFormat, InteractiveElement, IntoElement,
    ParentElement, Render, StatefulInteractiveElement, Styled, Window, div, img, rems,
};
use std::sync::Arc;

pub struct Logo {
    logo: Entity<ImageButton>,
    on_click: Option<Box<dyn Fn() + 'static>>,
}
impl Logo {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self {
            on_click: None,
            logo: cx.new(|_| {
                let logo = Arc::new(Image::from_bytes(
                    ImageFormat::Png,
                    include_bytes!("../../../app/assets/logo.png").to_vec(),
                ));
                ImageButton::new(
                    "logo",
                    ImageButtonBuilder::img(move || img(logo.clone())),
                    rems(1.).into(),
                    rems(1.).into(),
                )
                .with_styled(|img| img.rounded_full())
                .with_hovered_opacity(0.5)
                .with_activated_scale(0.95)
            }),
        }
    }

    pub fn with_on_click(mut self, on_click: impl Fn() + 'static) -> Self {
        self.on_click = Some(Box::new(on_click));
        self
    }
}
impl Render for Logo {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("logo")
            .m_1()
            .on_click(cx.listener(|this, _, _, _| {
                if let Some(on_click) = &this.on_click {
                    on_click();
                }
            }))
            .child(self.logo.clone())
    }
}
