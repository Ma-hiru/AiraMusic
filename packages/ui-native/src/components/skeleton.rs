use gpui::{
    AbsoluteLength, Animation, AnimationExt, Div, ElementId, ParentElement, Styled, div,
    linear_color_stop, linear_gradient, opaque_grey, relative, white,
};
use std::time::Duration;

#[allow(non_snake_case)]
pub fn Skeleton(id: impl Into<ElementId>, width: AbsoluteLength, height: AbsoluteLength) -> Div {
    let transparent = white().opacity(0.0);
    let highlight = white().opacity(0.25);

    div()
        .relative()
        .overflow_hidden()
        .w(width)
        .h(height)
        .bg(opaque_grey(0.5, 0.18))
        .child(
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .w(relative(0.4))
                .flex()
                .flex_row()
                // 左半部分：透明 → 高亮
                .child(div().flex_1().h_full().bg(linear_gradient(
                    90.0,
                    linear_color_stop(transparent, 0.0),
                    linear_color_stop(highlight, 1.0),
                )))
                // 右半部分：高亮 → 透明
                .child(div().flex_1().h_full().bg(linear_gradient(
                    90.0,
                    linear_color_stop(highlight, 0.0),
                    linear_color_stop(transparent, 1.0),
                )))
                .with_animation(
                    id,
                    Animation::new(Duration::from_millis(1200)).repeat(),
                    |div, delta| div.left(relative(-0.4 + delta * 1.4)),
                ),
        )
}
