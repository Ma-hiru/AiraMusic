use crate::utils::size::scale_size;
use gpui::{
    AbsoluteLength, AnimationExt, Context, Div, Img, InteractiveElement, IntoElement, MouseButton,
    ParentElement, Render, SharedString, SpringAnimation, SpringConfig, StatefulInteractiveElement,
    Styled, Svg, Window, div, opaque_grey,
};

pub struct ImageButtonBuilder(
    Option<Box<dyn Fn() -> Img + 'static>>,
    Option<Box<dyn Fn() -> Svg + 'static>>,
);
impl ImageButtonBuilder {
    pub fn img(builder: impl Fn() -> Img + 'static) -> Self {
        Self(Some(Box::new(builder)), None)
    }

    pub fn svg(builder: impl Fn() -> Svg + 'static) -> Self {
        Self(None, Some(Box::new(builder)))
    }

    pub fn with_img_style(mut self, style: impl Fn(Img) -> Img + 'static) -> Self {
        self.0 = match self.0 {
            Some(img) => Some(Box::new(move || style(img()))),
            None => None,
        };
        self
    }

    pub fn with_svg_style(mut self, style: impl Fn(Svg) -> Svg + 'static) -> Self {
        self.1 = match self.1 {
            Some(svg) => Some(Box::new(move || style(svg()))),
            None => None,
        };
        self
    }

    pub fn call(&self) -> Div {
        if let Some(builder) = &self.0 {
            // GPUI 用图片自身的元素 ID 保存加载状态和延迟占位计时器。
            return div()
                .overflow_hidden()
                .child(builder().id("image").size_full());
        }
        if let Some(builder) = &self.1 {
            return div().overflow_hidden().child(builder().w_full().h_full());
        }
        panic!("ImageButtonBuilder is empty")
    }
}

pub struct ImageButton {
    id: SharedString,
    builder: ImageButtonBuilder,
    height: AbsoluteLength,
    width: AbsoluteLength,
    hovered: bool,
    activated: bool,
    on_click: Option<Box<dyn Fn() + 'static>>,
    hovered_opacity: f32,
    activated_scale: f32,
    styled: Option<Box<dyn Fn(Div) -> Div + 'static>>,
    skeleton: bool,
}
impl ImageButton {
    pub fn new(
        id: impl Into<SharedString>,
        builder: ImageButtonBuilder,
        height: AbsoluteLength,
        width: AbsoluteLength,
    ) -> Self {
        Self {
            builder,
            width,
            height,
            styled: None,
            id: id.into(),
            hovered: false,
            activated: false,
            skeleton: false,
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

    pub fn with_on_click(mut self, on_click: impl Fn() + 'static) -> Self {
        self.on_click = Some(Box::new(on_click));
        self
    }

    pub fn with_styled(mut self, styled: impl Fn(Div) -> Div + 'static) -> Self {
        self.styled = Some(Box::new(styled));
        self
    }

    pub fn with_skeleton(mut self, skeleton: bool) -> Self {
        self.skeleton = skeleton;
        self
    }
}
impl Render for ImageButton {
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
        let height = self.height;
        let width = self.width;
        let mut image = self
            .styled
            .as_ref()
            .map(|styled| styled(self.builder.call()))
            .unwrap_or_else(|| self.builder.call());

        if self.skeleton {
            image = image.bg(opaque_grey(0.5, 0.2)).opacity(0.5)
        }

        div().relative().h(height).w(width).child(
            image
                .h(height)
                .w(width)
                .absolute()
                .inset_0()
                .id(self.id.clone())
                .cursor_pointer()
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
                .with_spring(
                    SharedString::from(format!("{}-opacity", self.id)),
                    SpringAnimation::new(spring).to(opacity),
                    |img, opacity| img.opacity(opacity),
                )
                .with_spring(
                    SharedString::from(format!("{}-scale", self.id)),
                    SpringAnimation::new(spring).to(scale),
                    move |this, scale| {
                        this.map_element(|img| {
                            img.h(scale_size(height, scale)).w(scale_size(width, scale))
                        })
                    },
                ),
        )
    }
}
