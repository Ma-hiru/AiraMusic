use crate::model::theme::{Colors, Theme};
use gpui::{Global, Hsla, rgb, white};

pub(super) struct ThemeState(pub Colors);
impl Global for ThemeState {}

impl From<Theme> for ThemeState {
    fn from(theme: Theme) -> Self {
        let get = |name: &str, tone: &str| -> Option<Hsla> {
            let value = *theme.palette.get(name)?.get(tone)?;
            (value <= 0xffffff).then(|| rgb(value).into())
        };
        let mix = |a: Hsla, b: Hsla, alpha| a.blend(b.opacity(alpha));
        let mut fallback: Hsla = rgb(theme.main_color).into();
        fallback.l = fallback.l.clamp(0.73, 0.88);
        // 对齐 UI 的 palette.css。深色玻璃上的小字选用较亮的 80 色阶，
        // 按钮则成对沿用 worker 计算过对比度的 fill/ink，避免亮底白图标。
        let accent = get("primary", "80").unwrap_or(fallback);
        let secondary = get("secondary", "80").unwrap_or(accent);
        let tertiary = get("tertiary", "80").unwrap_or(secondary);
        let base = get("neutral", "10").unwrap_or(rgb(0x101924).into());
        let surface = mix(base, get("neutral", "20").unwrap_or(accent), 0.30);
        let container = get("primary", "25").unwrap_or(mix(surface, accent, 0.18));
        let fill = get("accent", "fill").zip(get("accent", "ink"));
        let (fill, ink) = fill.unwrap_or((accent, rgb(0x14171b).into()));
        Self(Colors {
            surface: mix(surface, container, 0.25),
            popover: mix(
                get("neutral", "25").unwrap_or(surface),
                get("primary", "35").unwrap_or(container),
                0.26,
            ),
            text: get("neutral", "95").unwrap_or(white()),
            muted: get("neutralVariant", "80").unwrap_or(white().opacity(0.74)),
            outline: get("neutralVariant", "60").unwrap_or(white().opacity(0.54)),
            selection: mix(container, accent, 0.09),
            hover: get("secondary", "25").unwrap_or(mix(surface, secondary, 0.12)),
            accent,
            secondary,
            tertiary,
            fill,
            ink,
            fill_hover: get("accent", "hover").unwrap_or(fill),
            fill_active: get("accent", "active").unwrap_or(fill),
            heart: get("error", "70").unwrap_or(rgb(0xff8093).into()),
        })
    }
}

#[test]
fn resolve_monet_roles() {
    let theme: Theme = serde_json::from_value(serde_json::json!({
        "main_color":123,
        "palette":{
            "primary":{"80":15641150},"neutral":{"95":16645629},
            "accent":{"fill":589826,"ink":16777215},"error":{"70":16751155}
        }
    }))
    .unwrap();
    let c = ThemeState::from(theme).0;
    assert_eq!(c.accent, Hsla::from(rgb(15641150)));
    assert_eq!(c.text, Hsla::from(rgb(16645629)));
    assert_eq!(c.ink, white());
    assert_eq!(c.fill, Hsla::from(rgb(589826)));
    assert_eq!(c.heart, Hsla::from(rgb(16751155)));
}

#[test]
fn empty_palette_uses_main_color() {
    let theme = Theme {
        main_color: 0,
        palette: Default::default(),
    };
    let colors = ThemeState::from(theme).0;
    assert!(colors.accent.l > 0.7 && colors.surface.l < 0.4);
}
