use crate::model::binding::ShortcutBinding;
use gpui::Keystroke;

pub fn matches(key: &Keystroke, b: &ShortcutBinding) -> bool {
    let m = key.modifiers;
    let name = match key.key.as_str() {
        "space" => " ",
        "up" => "ArrowUp",
        "down" => "ArrowDown",
        "left" => "ArrowLeft",
        "right" => "ArrowRight",
        "pageup" => "PageUp",
        "pagedown" => "PageDown",
        s => s,
    };
    (m.control, m.alt, m.shift, m.platform) == (b.ctrl, b.alt, b.shift, b.meta)
        && (name.eq_ignore_ascii_case(&b.key)
            || key
                .key_char
                .as_deref()
                .is_some_and(|c| c.eq_ignore_ascii_case(&b.key)))
}

#[cfg(test)]
mod tests {
    use super::matches;
    use crate::model::binding::ShortcutBinding;
    use gpui::Keystroke;
    #[test]
    fn maps_local_shortcuts_only_with_matching_modifiers() {
        let mut binding = ShortcutBinding {
            key: "ArrowLeft".into(),
            alt: true,
            ctrl: false,
            meta: false,
            shift: false,
        };
        assert!(matches(&Keystroke::parse("alt-left").unwrap(), &binding));
        assert!(!matches(&Keystroke::parse("left").unwrap(), &binding));
        binding.alt = false;
        binding.key = " ".into();
        assert!(matches(&Keystroke::parse("space").unwrap(), &binding));
    }
}
