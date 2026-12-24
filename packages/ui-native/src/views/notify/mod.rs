mod layout;
mod notify_cover;
mod notify_info;
mod notify_title;
mod notify_view;
mod slide;

pub use layout::NotifyLayout;

pub(crate) const WIDTH: f32 = 336.;
pub(crate) const HEADER_HEIGHT: f32 = 80.;
const DETAILS_HEIGHT: f32 = 242.;
