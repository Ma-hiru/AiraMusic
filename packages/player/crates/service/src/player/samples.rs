use super::{AudioStatus, SampleStream, engine::Engine};
use crate::analyzer::MAX_FPS;
use anyhow::Result;
use mpv::{MpvPlayerPcmFrame, MpvPlayerSessionID};
use std::{
    collections::VecDeque,
    sync::{Arc, mpsc},
};
use tokio::sync::broadcast;

pub(crate) struct Samples {
    pub id: MpvPlayerSessionID,
    pub time: f64,
    pub rate: u32,
    pub channels: u16,
    pub data: Box<[f32]>,
}

// 48 kHz 单声道时，mpv 一次可能交付 2048 帧（约 43 ms）。若直接广播，每个
// 窗口一块只做一次 FFT，频谱就会被限制在约 23 FPS。先按最高订阅帧率分块，
// 让播放时钟分批释放，避免在一个 WS 写入周期突发多帧。切片始终对齐完整声道。
// 第二项是相对原始 PTS 的输出时间，交给持有播放状态的 Engine 换算为媒体时间。
fn split_pcm(frame: MpvPlayerPcmFrame<'_>) -> impl Iterator<Item = (Samples, f64)> {
    let rate = frame.sample_rate;
    let step = (rate / u32::from(MAX_FPS)).max(1) as usize;
    let time = frame.position.map_or(-1., |p| p.as_secs_f64());
    frame
        .samples
        .chunks(step * frame.channels as usize)
        .enumerate()
        .map(move |(i, data)| {
            (
                Samples {
                    id: frame.id,
                    time,
                    rate,
                    channels: frame.channels,
                    data: data.into(),
                },
                (i * step) as f64 / rate as f64,
            )
        })
}

pub(super) struct Tap {
    rx: mpsc::Receiver<(Samples, f64)>,
    pending: VecDeque<Samples>,
    tx: broadcast::Sender<Arc<Samples>>,
}

impl Tap {
    pub fn reset(&mut self) {
        self.pending.clear();
        while self.rx.try_recv().is_ok() {}
    }
}

impl Engine {
    pub fn subscribe_samples(&mut self) -> Result<SampleStream> {
        if let Some(tap) = &self.tap {
            return Ok(tap.tx.subscribe());
        }
        // mpv 给出的 samples 是借用切片，仅复制一次。回调只投递有界消息，
        // 时间对齐、FFT 和网络写入都在回调返回后进行。
        let (sender, rx) = mpsc::sync_channel(256);
        self.mpv.on_pcm(move |f| {
            for block in split_pcm(f) {
                if sender.try_send(block).is_err() {
                    break;
                }
            }
        })?;
        let (tx, stream) = broadcast::channel(32);
        self.tap = Some(Tap {
            rx,
            pending: VecDeque::new(),
            tx,
        });
        Ok(stream)
    }

    pub fn flush_samples(&mut self) {
        let Some(tap) = &mut self.tap else { return };
        if tap.tx.receiver_count() == 0 {
            self.mpv.clear_pcm_callback();
            self.tap = None;
            return;
        }
        while let Ok((mut block, offset)) = tap.rx.try_recv() {
            if Some(block.id) != self.entry {
                continue;
            }
            if block.time >= 0. {
                block.time += offset * self.state.speed;
            }
            if tap.pending.len() == 512 {
                tap.pending.pop_front();
            }
            tap.pending.push_back(block);
        }
        if self.state.status != AudioStatus::Playing || self.state.seeking || tap.pending.is_empty()
        {
            return;
        }
        // tap 位于设备输出队列之前，PTS 可能早于实际播放就已到达。
        // 以 mpv 的媒体时钟释放数据，暂停时冻结，跳转时丢弃旧时间轴。
        let clock = self
            .mpv
            .position()
            .ok()
            .flatten()
            .map_or(self.state.current_time, |t| t.as_secs_f64());
        while let Some(block) = tap.pending.front() {
            if block.time > clock + 0.010 {
                break;
            }
            let mut block = tap.pending.pop_front().unwrap();
            if block.time < 0. {
                block.time = clock;
            }
            if clock - block.time <= 0.30 {
                let _ = tap.tx.send(Arc::new(block));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        analyzer::Analyzer,
        websocket::{SpectrumOptions, Subscriptions},
    };

    #[test]
    fn large_pcm_blocks_keep_each_subscribers_frame_rate() {
        // 同一秒的交错 PCM 同时交给两个窗口，覆盖单声道大块、双声道和非整数步长。
        for (rate, channels) in [(48000u32, 1u16), (44100, 2)] {
            let data = vec![0.5; rate as usize * channels as usize];
            let mut consumed = 0;
            let mut windows = [(60, Analyzer::default(), 0), (120, Analyzer::default(), 0)];
            for input in data.chunks(2048) {
                let start = consumed;
                for (mut block, offset) in split_pcm(MpvPlayerPcmFrame {
                    id: MpvPlayerSessionID(1),
                    position: None,
                    sample_rate: rate,
                    channels,
                    samples: input,
                }) {
                    assert_eq!(block.data.len() % channels as usize, 0);
                    let clock = |n: usize| n as f64 / channels as f64 / rate as f64;
                    block.time = clock(start) + offset;
                    assert!((block.time - clock(consumed)).abs() < 1e-9);
                    consumed += block.data.len();
                    for (fps, analyzer, count) in &mut windows {
                        let sub = Subscriptions {
                            spectrum: Some(SpectrumOptions {
                                fft_size: 256,
                                fps_limit: *fps,
                                ..Default::default()
                            }),
                            ..Default::default()
                        };
                        *count += analyzer.feed(&block, sub).len();
                    }
                }
            }
            assert_eq!(consumed, data.len());
            for (fps, _, count) in windows {
                assert_eq!(count, fps as usize);
            }
        }
    }
}
