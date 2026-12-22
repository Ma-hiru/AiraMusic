use gpui::{Div, IntoElement, ParentElement};

pub fn split_components(
    texts: impl IntoIterator<Item = impl IntoElement>,
    split: impl Fn() -> Div,
    container: impl FnOnce() -> Div,
) -> Div {
    let mut container = container();

    for (i, ar) in texts.into_iter().enumerate() {
        if i > 0 {
            container = container.child(split())
        }
        container = container.child(ar)
    }

    container
}
