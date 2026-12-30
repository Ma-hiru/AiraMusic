use super::{AudioStatus, SampleStream, engine::Engine};
use anyhow::Result;
use mpv::MpvPlayerSessionID;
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

pub(super) struct Tap {
    rx: mpsc::Receiver<Samples>,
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
            let _ = sender.try_send(Samples {
                id: f.id,
                time: f.position.map_or(-1., |p| p.as_secs_f64()),
                rate: f.sample_rate,
                channels: f.channels,
                data: f.samples.into(),
            });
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
        while let Ok(block) = tap.rx.try_recv() {
            if Some(block.id) != self.entry {
                continue;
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
