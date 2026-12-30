//! cargo run --example pcm_meter [-- 音频路径或直链]
//! 默认校验已知双声道样本，传入音源时分析开头约两秒。始终使用 Null，不会出声。
mod common;

use anyhow::{Context, Result, bail, ensure};
use mpv::{MpvPlayer, MpvPlayerEvent as Event, MpvPlayerOutput, MpvPlayerPcmFrame};
use std::{sync::mpsc, time::Instant};

enum Message {
    Levels {
        rate: u32,
        frames: usize,
        peaks: Vec<f32>,
    },
    Finished(Event),
}

fn levels(frame: MpvPlayerPcmFrame<'_>) -> Message {
    // 每个 PCM 块的样本切片只在回调期间有效。只传递各声道峰值，不复制整块音频。
    let channels = usize::from(frame.channels);
    let mut peaks = vec![0.0_f32; channels];
    for samples in frame.samples.chunks_exact(channels) {
        for (peak, sample) in peaks.iter_mut().zip(samples) {
            *peak = peak.max(sample.abs());
        }
    }
    Message::Levels {
        rate: frame.sample_rate,
        frames: frame.samples.len() / channels,
        peaks,
    }
}

fn main() -> Result<()> {
    let source = std::env::args().nth(1);
    let fixture = source
        .is_none()
        .then(|| common::wav(16_384, -8_192))
        .transpose()?;
    let path = source
        .as_deref()
        .or_else(|| fixture.as_ref()?.to_str())
        .context("路径不是 UTF-8")?;
    let player = MpvPlayer::with_output(MpvPlayerOutput::Null)?;
    let (send, messages) = mpsc::channel();
    let pcm = send.clone();
    player.on_pcm(move |frame| {
        let _ = pcm.send(levels(frame));
    })?;
    player.on_event(move |event| {
        if matches!(
            event,
            Event::Ended(_)
                | Event::Error { .. }
                | Event::Stopped { .. }
                | Event::Shutdown
                | Event::QueueOverflow
        ) {
            let _ = send.send(Message::Finished(event));
        }
    });
    player.load(path)?;

    let start = Instant::now();
    let mut elapsed = 0.0;
    let mut next_report = 0.0;
    let mut blocks = 0;
    loop {
        match messages.recv_timeout(common::TIMEOUT.saturating_sub(start.elapsed()))? {
            Message::Levels {
                rate,
                frames,
                peaks,
            } => {
                if fixture.is_some() {
                    ensure!(
                        rate == 16_000 && peaks == [0.5, 0.25],
                        "电平异常 {rate} Hz {peaks:?}"
                    );
                }
                if elapsed >= next_report {
                    println!("{elapsed:.3} s   {rate} Hz   各声道峰值 {peaks:.4?}");
                    next_report += 0.25;
                }
                blocks += 1;
                elapsed += frames as f64 / f64::from(rate);
                if elapsed >= 2.0 {
                    player.stop()?;
                    break;
                }
            }
            Message::Finished(Event::Ended(_)) => break,
            Message::Finished(event) => bail!("播放失败 {event:?}"),
        }
    }
    player.clear_pcm_callback();
    ensure!(blocks > 0, "没有收到 PCM 回调");
    println!("收到 {blocks} 块 PCM，合计 {elapsed:.3} 秒");
    Ok(())
}
