use crate::utils::size::scale_size;
use gpui::{
    AbsoluteLength, AnimationExt, Context, InteractiveElement, IntoElement, MouseButton,
    ParentElement, Render, SharedString, SpringAnimation, SpringConfig, StatefulInteractiveElement,
    Styled, Window, div,
};

pub struct TextButton {
    hovered: bool,
    activated: bool,
    text: SharedString,
    id: SharedString,
    text_size: AbsoluteLength,
    on_click: Option<Box<dyn Fn()>>,
    hovered_opacity: f32,
    activated_scale: f32,
}
impl TextButton {
    pub fn new(id: impl Into<SharedString>, text_size: AbsoluteLength) -> Self {
        Self {
            id: id.into(),
            text_size,
            hovered: false,
            activated: false,
            text: "".into(),
            on_click: None,
            hovered_opacity: 0.7,
            activated_scale: 0.98,
        }
    }

    pub fn with_hovered_opacity(mut self, hovered_opacity: f32) -> Self {
        self.hovered_opacity = hovered_opacity;
        self
    }

    pub fn with_activated_scale(mut self, activated_scale: f32) -> Self {
        self.activated_scale = activated_scale;
        self
    }

    pub fn with_text(mut self, text: impl Into<SharedString>) -> Self {
        self.text = text.into();
        self
    }

    pub fn with_on_click(mut self, on_click: impl Fn() + 'static) -> Self {
        self.on_click = Some(Box::new(on_click));
        self
    }
}
impl Render for TextButton {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let spring = SpringConfig::new(170.0, 26.0, 1.0);
        let opacity = if self.hovered {
            self.hovered_opacity
        } else {
            1.0
        };
        let scale = if self.activated {
            self.activated_scale
        } else {
            1.0
        };
        let text_size = self.text_size;

        div()
            .relative()
            .min_w_0()
            .max_w_full()
            .overflow_hidden()
            .text_size(text_size)
            .child(
                div()
                    .whitespace_nowrap()
                    .opacity(0.)
                    .child(self.text.clone()),
            )
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .id(self.id.clone())
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .on_hover(cx.listener(|this, hovered, _, cx| {
                        this.hovered = *hovered;
                        cx.notify();
                    }))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(|this, _, _, cx| {
                            this.activated = true;
                            cx.notify();
                        }),
                    )
                    .on_mouse_up(
                        MouseButton::Left,
                        cx.listener(|this, _, _, cx| {
                            this.activated = false;
                            cx.notify();
                        }),
                    )
                    .on_mouse_up_out(
                        MouseButton::Left,
                        cx.listener(|this, _, _, cx| {
                            this.activated = false;
                            cx.notify();
                        }),
                    )
                    .on_click(cx.listener(|this, _, _, _| {
                        if let Some(on_click) = &this.on_click {
                            on_click();
                        }
                    }))
                    .child(div().w_full().min_w_0().truncate().child(self.text.clone()))
                    .with_spring(
                        SharedString::from(format!("{}-opacity", self.id)),
                        SpringAnimation::new(spring).to(opacity),
                        |div, opacity| div.opacity(opacity),
                    )
                    .with_spring(
                        SharedString::from(format!("{}-scale", self.id)),
                        SpringAnimation::new(spring).to(scale),
                        move |this, scale| {
                            this.map_element(|div| div.text_size(scale_size(text_size, scale)))
                        },
                    ),
            )
    }
}
