#![allow(non_snake_case)]
mod image;
mod mmcq;
mod model;

use image::{decode_image, decode_rgba, filter_pixels, resize_bilinear};
use mmcq::mmcq;
use model::DecodedResult;
pub use model::{FilterOptions, Pixel};
#[cfg(feature = "bindings")]
use wasm_bindgen::prelude::wasm_bindgen;

/// 使用 MMCQ 算法提取图片主色调
#[cfg(feature = "bindings")]
#[wasm_bindgen]
pub fn extractPalette(
    imageBytes: &[u8],
    dst_width: usize,
    dst_height: usize,
    count: usize,
    options: Option<FilterOptions>,
) -> Vec<String> {
    extract_palette(imageBytes, dst_width, dst_height, count, options)
        .iter()
        .map(ToString::to_string)
        .collect()
}

/// Native 与 WASM 使用同一套缩放、像素过滤和候选色排序。
pub fn extract_palette(
    image_bytes: &[u8],
    dst_width: usize,
    dst_height: usize,
    count: usize,
    options: Option<FilterOptions>,
) -> Vec<Pixel> {
    let decoded = match decode_image(image_bytes) {
        Ok(d) => d,
        Err(_) => return vec![],
    };
    extract_from_pixels(decoded, dst_width, dst_height, count, options)
}

/// 调用者已限制尺寸并解码时直接复用 RGBA 数据。
pub fn extract_palette_rgba(
    rgba: &::image::RgbaImage,
    dst_width: usize,
    dst_height: usize,
    count: usize,
    options: Option<FilterOptions>,
) -> Vec<Pixel> {
    extract_from_pixels(decode_rgba(rgba), dst_width, dst_height, count, options)
}

fn extract_from_pixels(
    decoded: DecodedResult,
    dst_width: usize,
    dst_height: usize,
    count: usize,
    options: Option<FilterOptions>,
) -> Vec<Pixel> {
    let pixels = resize_bilinear(decoded, dst_width, dst_height);
    let filtered_pixels = filter_pixels(pixels, options);
    let mut boxes = mmcq(filtered_pixels, count);

    boxes.sort_by(|a, b| b.score().partial_cmp(&a.score()).unwrap());

    boxes.iter().map(|b| b.average_color()).collect()
}
