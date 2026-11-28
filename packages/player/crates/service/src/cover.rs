use crate::provider::Provider;
use anyhow::{Context, Result, ensure};
use image::{
    ImageReader, Limits,
    imageops::{FilterType, resize},
};
use material_colors::{
    color::{Argb, linearized},
    hct::Hct,
    palette::{CorePalette, TonalPalette},
    quantize::{Quantizer, QuantizerCelebi},
    score::Score,
};
use reqwest::{Client, Url};
use serde::Serialize;
use std::{
    collections::{BTreeMap, VecDeque},
    io::Cursor,
    sync::Arc,
    time::Duration,
};
use tokio::sync::{Mutex, OnceCell, Semaphore};

const TONES: [i32; 15] = [0, 10, 20, 25, 30, 35, 40, 50, 60, 70, 80, 90, 95, 99, 100];
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageColors {
    cover_colors: Vec<String>,
    palettes: Palettes,
}

type Colors = BTreeMap<i32, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Palettes {
    primary: Colors,
    secondary: Colors,
    tertiary: Colors,
    neutral: Colors,
    neutral_variant: Colors,
    error: Colors,
    accent: Accent,
}

#[derive(Serialize)]
struct Accent {
    fill: String,
    ink: String,
    hover: String,
    active: String,
}

type PaletteCell = Arc<OnceCell<Arc<ImageColors>>>;

pub struct Covers {
    client: Client,
    provider: Provider,
    cache: Mutex<VecDeque<((String, u32), PaletteCell)>>,
    workers: Semaphore,
}

impl Covers {
    pub fn new(provider: Provider) -> Result<Self> {
        Ok(Self {
            client: Client::builder().timeout(Duration::from_secs(15)).build()?,
            provider,
            cache: Mutex::new(VecDeque::new()),
            workers: Semaphore::new(2),
        })
    }

    pub async fn get(&self, url: &str, dimension: Option<u32>) -> Result<Arc<ImageColors>> {
        let dimension = dimension.unwrap_or(128).clamp(1, 256);
        let (key, source) = self.source(url)?;
        let cell = {
            let mut cache = self.cache.lock().await;
            let key = (key, dimension);
            let index = cache.iter().position(|(cached, _)| cached == &key);
            let (key, cell) = index
                .and_then(|index| cache.remove(index))
                .unwrap_or_else(|| (key, Arc::new(OnceCell::new())));
            cache.push_back((key, cell.clone()));
            if cache.len() > 64 {
                cache.pop_front();
            }
            cell
        };
        // 相同封面共享任务。读取和解码都在音频控制循环外完成。
        let result = cell
            .get_or_try_init(|| async {
                let _permit = self.workers.acquire().await?;
                let mut response = self
                    .client
                    .get(source)
                    .send()
                    .await
                    .and_then(reqwest::Response::error_for_status)
                    .map_err(reqwest::Error::without_url)?;
                let mut bytes = Vec::new();
                while let Some(chunk) = response
                    .chunk()
                    .await
                    .map_err(reqwest::Error::without_url)?
                {
                    ensure!(bytes.len() + chunk.len() <= MAX_BYTES, "封面文件过大");
                    bytes.extend_from_slice(&chunk);
                }
                tokio::task::spawn_blocking(move || analyze(&bytes, dimension).map(Arc::new))
                    .await?
            })
            .await?;
        Ok(result.clone())
    }

    fn source(&self, source: &str) -> Result<(String, Url)> {
        let url = Url::parse(source).or_else(|_| Url::parse("http://localhost/")?.join(source))?;
        if url.path() == "/cache/api/read" {
            let id = url
                .query_pairs()
                .find_map(|(key, value)| (key == "id").then(|| value.into_owned()))
                .context("缓存封面缺少 ID")?;
            let source = self.provider.cache_url(&id).context("缓存服务不可用")?;
            return Ok((format!("cache:{id}"), source));
        }
        ensure!(
            matches!(url.scheme(), "http" | "https") && !source.starts_with('/'),
            "不支持的封面地址"
        );
        Ok((url.to_string(), url))
    }
}

fn analyze(bytes: &[u8], dimension: u32) -> Result<ImageColors> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    // 先核对图片尺寸。与旧端一致，MMCQ 可用时首个候选色作为 HCT 种子。
    let image = reader.decode()?.into_rgba8();
    let colors =
        wasm::theme::extract_palette_rgba(&image, dimension as usize, dimension as usize, 16, None)
            .into_iter()
            .map(|pixel| Argb::new(255, pixel.r, pixel.g, pixel.b))
            .collect::<Vec<_>>();
    if let Some(&seed) = colors.first() {
        return Ok(build(seed, colors));
    }

    let pixels = resize(&image, dimension, dimension, FilterType::Triangle)
        .pixels()
        .filter(|pixel| pixel[3] == 255)
        .map(|pixel| Argb::new(255, pixel[0], pixel[1], pixel[2]))
        .collect::<Vec<_>>();
    ensure!(!pixels.is_empty(), "图片没有可用于取色的不透明像素");
    let result = QuantizerCelebi::quantize(&pixels, 128);
    let seed = Score::score(&result.color_to_count, Some(1), None, None)[0];
    let mut colors = result.color_to_count.iter().collect::<Vec<_>>();
    colors.sort_by_key(|(color, count)| (**color != seed, std::cmp::Reverse(**count)));
    Ok(build(
        seed,
        colors
            .into_iter()
            .take(16)
            .map(|(color, _)| *color)
            .collect(),
    ))
}

fn build(seed: Argb, cover_colors: Vec<Argb>) -> ImageColors {
    let palette = CorePalette::of(seed);
    let source = Hct::new(seed);
    let channels = [seed.red, seed.green, seed.blue];
    let gray = channels.iter().max().unwrap() - channels.iter().min().unwrap() <= 2;
    let chroma = if gray { 0.0 } else { source.get_chroma() };
    let primary = TonalPalette::from_hue_and_chroma(source.get_hue(), chroma);
    let serialize = |palette: TonalPalette| {
        TONES
            .into_iter()
            .map(|tone| (tone, palette.tone(tone).to_hex_with_pound()))
            .collect()
    };
    let tone = source.get_tone().clamp(46.0, 82.0);
    let at = |tone: f64| Argb::from(primary.get_hct(tone));
    let fill = at(tone);
    let black = Argb::new(255, 0, 0, 0);
    let white = Argb::new(255, 255, 255, 255);
    let ink = if contrast(fill, black) >= contrast(fill, white) {
        black
    } else {
        white
    };
    let readable = |tone| {
        let candidate = at(tone);
        if contrast(candidate, ink) >= 4.5 {
            candidate
        } else {
            fill
        }
        .to_hex_with_pound()
    };
    ImageColors {
        cover_colors: cover_colors.iter().map(Argb::to_hex_with_pound).collect(),
        palettes: Palettes {
            primary: serialize(primary),
            secondary: serialize(palette.secondary),
            tertiary: serialize(palette.tertiary),
            neutral: serialize(palette.neutral),
            neutral_variant: serialize(palette.neutral_variant),
            error: serialize(palette.error),
            accent: Accent {
                fill: fill.to_hex_with_pound(),
                ink: ink.to_hex_with_pound(),
                hover: readable(tone + 6.0),
                active: readable(tone - 6.0),
            },
        },
    }
}

fn contrast(a: Argb, b: Argb) -> f64 {
    let luminance = |c: Argb| {
        (0.2126 * linearized(c.red) + 0.7152 * linearized(c.green) + 0.0722 * linearized(c.blue))
            / 100.0
    };
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_accent_state_preserves_readability_and_gray_seed() {
        for hex in ["#cfcfcf", "#f8c9d3", "#01203e", "#ff1f3d"] {
            let seed: Argb = hex.parse().unwrap();
            let palette = build(seed, vec![seed]).palettes;
            let ink = palette.accent.ink.parse().unwrap();
            for color in [
                palette.accent.fill,
                palette.accent.hover,
                palette.accent.active,
            ] {
                assert!(contrast(color.parse().unwrap(), ink) >= 4.5);
            }
            if hex == "#cfcfcf" {
                let gray: Argb = palette.primary[&60].parse().unwrap();
                assert_eq!(gray.red, gray.blue);
            }
        }
    }
}
