use crate::{
    player::Samples,
    websocket::{Subscriptions, binary::BinaryFrame},
};
use aira_spectrum::analyzer::SpectrumAnalyzer;
use anyhow::{Result, ensure};
use axum::body::Bytes;
use std::collections::VecDeque;

// 采样分块、播放时钟轮询和 WS 订阅校验必须使用同一个帧率上限。
pub(crate) const MAX_FPS: u16 = 120;

impl Subscriptions {
    pub(crate) fn binary(&self) -> bool {
        self.spectrum.is_some() || self.pcm || self.waveform
    }
    pub(crate) fn validate(&self) -> Result<()> {
        if let Some(o) = self.spectrum {
            ensure!(
                o.fft_size.is_power_of_two() && (256..=8192).contains(&o.fft_size),
                "fftSize 应为 256 到 8192 之间的 2 次幂"
            );
            ensure!(
                (1..=1024).contains(&o.num_bands),
                "numBands 应在 1 到 1024 之间"
            );
            ensure!(
                (1..=MAX_FPS).contains(&o.fps_limit),
                "fpsLimit 应在 1 到 {MAX_FPS} 之间"
            );
        }
        Ok(())
    }
}

/// 每个连接只维护自己的滑动窗口。频谱沿用渲染端的 Hann 窗和频带映射，
/// withPeaks 时仍以 [band, peak, ...] 交错输出。原始 PCM 保持多声道交错。
#[derive(Default)]
pub(crate) struct Analyzer {
    source: Option<(i64, u32, u16)>,
    fft: Option<SpectrumAnalyzer>,
    mono: VecDeque<f32>,
    last_time: Option<f64>,
    last_block: Option<f64>,
    frame_phase: usize,
    seq: u32,
}
impl Analyzer {
    pub fn feed(&mut self, block: &Samples, sub: Subscriptions) -> Vec<Bytes> {
        let mut frames = vec![];
        let Samples {
            rate,
            channels,
            time,
            ..
        } = *block;
        let key = (block.id.0, rate, channels);
        let previous = self.last_block.replace(time);
        if self.source != Some(key) || previous.is_some_and(|t| time < t || time - t > 0.250) {
            self.source = Some(key);
            self.last_time = None;
            self.mono.clear();
            self.frame_phase = 0;
            self.fft = sub.spectrum.map(|opts| {
                let mut fft = SpectrumAnalyzer::new(opts.fft_size, opts.num_bands, rate as f32);
                fft.set_smoothing(0.);
                fft
            });
        }
        let mut next = || {
            self.seq = self.seq.wrapping_add(1);
            self.seq
        };
        if sub.pcm {
            frames.push(
                BinaryFrame::Pcm {
                    sequence: next(),
                    time,
                    sample_rate: rate,
                    channels,
                    data: &block.data,
                }
                .encode(),
            );
        }
        if sub.spectrum.is_none() && !sub.waveform {
            return frames;
        }
        let opts = sub.spectrum.unwrap_or_default();
        for frame in block.data.chunks_exact(channels as usize) {
            if self.mono.len() == opts.fft_size {
                self.mono.pop_front();
            }
            self.mono
                .push_back(frame.iter().sum::<f32>() / channels as f32);
        }
        // 每个输入块最多覆盖 1/120 秒。用整数相位保留 44.1 kHz 等采样率下
        // 不能整除的余量，各窗口独立限帧，累积误差不会使实际刷新率超过订阅值。
        self.frame_phase += block.data.len() / channels as usize * opts.fps_limit as usize;
        if self.frame_phase >= rate as usize && self.mono.len() == opts.fft_size {
            self.frame_phase %= rate as usize;
            let samples = self.mono.make_contiguous();
            if sub.waveform {
                frames.push(
                    BinaryFrame::Waveform {
                        sequence: next(),
                        time,
                        data: samples,
                    }
                    .encode(),
                );
            }
            if let Some(fft) = &mut self.fft {
                fft.set_frame_interval(self.last_time.map_or(1000. / opts.fps_limit as f32, |t| {
                    ((time - t) * 1000.) as f32
                }));
                let values = if opts.with_peaks {
                    fft.analyze_frame_with_peaks(samples)
                } else {
                    fft.analyze_frame(samples)
                };
                frames.push(
                    BinaryFrame::Spectrum {
                        sequence: next(),
                        time,
                        data: &values,
                    }
                    .encode(),
                );
            }
            self.last_time = Some(time);
        }
        frames
    }
}
