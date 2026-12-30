use gpui::{prelude::*, *};
use std::sync::OnceLock;

macro_rules! icons {
    ($($name:ident => $module:ident),+ $(,)?) => {
        $(mod $module;)+
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Icon { $($name),+ }
        impl Icon {
            #[cfg(test)]
            const ALL: &[Self] = &[$(Self::$name),+];

            fn data(self, filled: bool) -> &'static [u8] {
                match self {
                    $(Self::$name => {
                        static SVG: [OnceLock<String>; 2] = [const { OnceLock::new() }; 2];
                        SVG[usize::from(filled)]
                            .get_or_init(|| markup($module::PATH, filled))
                            .as_bytes()
                    }),+
                }
            }
        }
    };
}
icons! {
    Album => album,
    Artist => artist,
    ChevronDown => chevron_down,
    ChevronRight => chevron_right,
    Close => close,
    Comments => comments,
    Copy => copy,
    Delete => delete,
    Disc => disc,
    Heart => heart,
    Info => info,
    Intelligence => intelligence,
    Loading => loading,
    Locked => locked,
    Music => music,
    Muted => muted,
    Next => next,
    Order => order,
    Pause => pause,
    Pin => pin,
    Play => play,
    Previous => previous,
    Queue => queue,
    Quit => quit,
    Repeat => repeat,
    RepeatOne => repeat_one,
    Resize => resize,
    Restart => restart,
    Search => search,
    ShowMain => show_main,
    Shuffle => shuffle,
    Unlocked => unlocked,
    Volume => volume,
}

fn markup(path: &str, filled: bool) -> String {
    let fill = if filled { "currentColor" } else { "none" };
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
        stroke="currentColor" stroke-width="1.9" stroke-linecap="round"
        stroke-linejoin="round" fill="{fill}"><path d="{path}"/></svg>"#
    )
}

pub fn icon(glyph: Icon, filled: bool) -> Svg {
    // GPUI 只读取 Svg 本身的文字颜色，未设置时整枚图标都不会绘制。
    svg()
        .size(px(18.))
        .text_color(white())
        .data(glyph.data(filled))
}

impl Icon {
    /// 使用同一个图标和动画状态，快速反向时从当前角度继续。
    pub fn turn(self, flipped: bool, side: f32) -> impl IntoElement {
        let angle = if flipped { std::f32::consts::PI } else { 0. };
        icon(self, false).size(px(side)).with_spring(
            "icon-angle",
            SpringAnimation::new(SpringConfig::new(310., 34., 1.)).to(angle),
            |svg, v| svg.with_transformation(Transformation::rotate(radians(v))),
        )
    }
}

pub fn brand(cx: &App, scale: f32) -> std::sync::Arc<RenderImage> {
    // GPUI 默认以两倍分辨率栅格化 SVG，按实际像素缩小以保留细线和边缘。
    let side = (16. * scale).round().max(1.) as u32;
    let source = cx
        .svg_renderer()
        .render_single_frame(
            include_bytes!("../../../../app/assets/logo.svg"),
            side as f32 / 512.,
        )
        .expect("bundled Aira logo");
    let size = source.size(0);
    let Some(image) = source.as_bytes(0).and_then(|bytes| {
        image::RgbaImage::from_raw(size.width.0 as u32, size.height.0 as u32, bytes.to_vec())
    }) else {
        return source;
    };
    let logo = image::imageops::resize(&image, side, side, image::imageops::FilterType::Lanczos3);
    std::sync::Arc::new(RenderImage::new(vec![image::Frame::new(logo)]))
}

#[cfg(test)]
mod tests {
    use super::{Icon, icon};
    use gpui::{Styled, SvgRenderer};
    use std::sync::Arc;
    #[test]
    fn every_icon_has_a_default_color_and_visible_pixels() {
        let renderer = SvgRenderer::new(Arc::new(()));
        for &glyph in Icon::ALL {
            for filled in [false, true] {
                assert!(
                    icon(glyph, filled).style().text.color.is_some(),
                    "{glyph:?}"
                );
                let image = renderer
                    .render_single_frame(glyph.data(filled), 1.)
                    .unwrap();
                assert!(
                    image
                        .as_bytes(0)
                        .unwrap()
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .any(|p| p[3] > 0),
                    "{glyph:?}"
                );
            }
        }
    }
}
