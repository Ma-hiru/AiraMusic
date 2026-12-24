use gpui::AbsoluteLength;

pub fn scale_size(size: AbsoluteLength, scale: f32) -> AbsoluteLength {
    match size {
        AbsoluteLength::Pixels(size) => AbsoluteLength::Pixels(size * scale),
        AbsoluteLength::Rems(size) => AbsoluteLength::Rems(size * scale),
    }
}
