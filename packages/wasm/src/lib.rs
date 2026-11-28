#[cfg(feature = "bindings")]
use wasm_bindgen::prelude::wasm_bindgen;

#[cfg(feature = "bindings")]
pub mod lyric;
#[cfg(feature = "bindings")]
pub mod renderer;
#[cfg(feature = "bindings")]
pub mod search;
pub mod spectrum;
#[cfg(feature = "palette")]
pub mod theme;

#[cfg(feature = "bindings")]
#[wasm_bindgen(start)]
pub fn init() {
    #[cfg(target_arch = "wasm32")]
    console_error_panic_hook::set_once();
}
