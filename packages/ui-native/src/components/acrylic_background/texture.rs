use gpui::RenderImage;
use image::{
    Frame, RgbaImage,
    imageops::{self, FilterType},
};
use std::sync::Arc;

pub(super) struct Texture {
    pub cover: Arc<RenderImage>,
    pub base: Arc<RenderImage>,
    pub blobs: [Arc<RenderImage>; 3],
}

fn bake(mut pixels: RgbaImage, blur: f32, brightness: f32, round: bool) -> Arc<RenderImage> {
    pixels = imageops::blur(&pixels, blur);
    let side = pixels.width() as f32;
    // GPUI 解码后的存储顺序是 BGRA。只加工背景，保留原图供左侧封面使用。
    for (x, y, p) in pixels.enumerate_pixels_mut() {
        let [b, g, r, _] = p.0;
        let l = 0.0722 * b as f32 + 0.7152 * g as f32 + 0.2126 * r as f32;
        // 白色封面和高光处压低亮度，避免流动时吞掉较小的注音与评论。
        let brightness = brightness * (1. - 0.30 * ((l - 128.) / 127.).clamp(0., 1.));
        for v in &mut p.0[..3] {
            *v = ((2. * *v as f32 - l) * brightness).round().clamp(0., 255.) as u8;
        }
        if round {
            let d = (x as f32 / side - 0.5).hypot(y as f32 / side - 0.5);
            let a = ((0.5 - d) / 0.34).clamp(0., 1.);
            p.0[3] = (a * a * (3. - 2. * a) * 255.) as u8;
        }
    }
    Arc::new(RenderImage::new(vec![Frame::new(pixels)]))
}

impl Texture {
    pub fn new(cover: Arc<RenderImage>) -> Option<Self> {
        let size = cover.size(0);
        let source = RgbaImage::from_raw(
            size.width.0 as u32,
            size.height.0 as u32,
            cover.as_bytes(0)?.to_vec(),
        )?;
        // 分辨率与屏幕 DPI 解耦，换歌时只在后台预处理一次。
        let thumb = imageops::resize(&source, 128, 128, FilterType::Triangle);
        let base = bake(thumb.clone(), 11., 0.64, false);
        let blobs = [(0, 0), (48, 48), (18, 38)].map(|(x, y)| {
            let sample = imageops::crop_imm(&thumb, x, y, 80, 80).to_image();
            bake(sample, 13., 0.92, true)
        });
        Some(Self { cover, base, blobs })
    }
    pub fn release(self, cx: &mut gpui::App) {
        for image in [self.cover, self.base].into_iter().chain(self.blobs) {
            cx.drop_image(image, None);
        }
    }
}
