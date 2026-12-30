use crate::components::icon::{Icon, icon};
use crate::components::skeleton::Skeleton;
use gpui::{
    Context, IntoElement, ObjectFit, ParentElement, Render, SharedUri, Styled, StyledImage, Window,
    div, img, px, white,
};

const COVER_SIZE: f32 = 54.;

pub struct NotifyCover {
    cover: Option<SharedUri>,
}

impl NotifyCover {
    pub fn new(cover: Option<SharedUri>) -> Self {
        Self { cover }
    }
    fn placeholder() -> gpui::AnyElement {
        div()
            .size(px(COVER_SIZE))
            .flex()
            .items_center()
            .justify_center()
            .child(
                icon(Icon::Music, false)
                    .size(px(24.))
                    .text_color(white().opacity(0.65)),
            )
            .into_any_element()
    }
}
impl Render for NotifyCover {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let container = div()
            .size(px(COVER_SIZE))
            .flex_shrink_0()
            .rounded_md()
            .overflow_hidden()
            .bg(white().opacity(0.1));
        match &self.cover {
            Some(image) => container.child(
                img(image.clone())
                    .size_full()
                    .object_fit(ObjectFit::Cover)
                    .rounded_md()
                    .with_loading(|| {
                        Skeleton(
                            "notify-cover-loading",
                            px(COVER_SIZE).into(),
                            px(COVER_SIZE).into(),
                        )
                        .into_any_element()
                    })
                    .with_fallback(Self::placeholder),
            ),
            None => container.child(Self::placeholder()),
        }
    }
}
