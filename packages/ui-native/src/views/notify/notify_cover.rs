use crate::components::skeleton::Skeleton;
use gpui::{
    Context, IntoElement, ObjectFit, ParentElement, Render, SharedUri, Styled, StyledImage, Window,
    div, img, px, svg, white,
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
                svg().size(px(24.)).text_color(white().opacity(0.65)).data(
                    br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="2.5"/><ellipse cx="18" cy="16" rx="3" ry="2.5"/></svg>"#,
                ),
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
