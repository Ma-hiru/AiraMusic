//! cargo run --example controls
//! 在回调中控制播放器，主线程只等最终结果。无需 Tokio 运行时。
mod common;

use anyhow::{Context, Result, bail, ensure};
use mpv::{MpvPlayer, MpvPlayerEvent as Event, MpvPlayerOutput};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};

fn main() -> Result<()> {
    let file = common::wav(0, 0)?;
    let player = Arc::new(MpvPlayer::with_output(MpvPlayerOutput::Null)?);
    player.set_volume(0.5)?;
    player.set_speed(1.25)?;
    let target = Duration::from_millis(600);
    let (tx, done) = mpsc::channel();
    let weak = Arc::downgrade(&player);
    let started = AtomicBool::new(false);

    // 回调由播放器持有，捕获 Weak 以免循环引用。恢复播放也会收到 Play，
    // 所以只在第一次 Play 时发出暂停命令。
    player.on_event(move |event| {
        let Some(player) = weak.upgrade() else { return };
        println!("{event:?}");
        // 回调里的 panic 会被捕获。把错误送回主线程，让示例明确返回失败。
        let result = (|| -> Result<_> {
            match event {
                Event::Play(_) if !started.swap(true, Ordering::Relaxed) => player.pause()?,
                Event::Pause(_) => player.seek(target)?,
                Event::Seeked(_) => {
                    let position = player.position()?.context("跳转后没有播放位置")?;
                    ensure!(
                        position.abs_diff(target) < Duration::from_millis(30),
                        "跳转偏移过大 {position:?}"
                    );
                    player.resume()?;
                }
                Event::Ended(id) => return Ok(Some(id)),
                Event::Error { error, .. } => return Err(error.into()),
                Event::Stopped { .. } | Event::QueueOverflow | Event::Shutdown => {
                    bail!("{event:?}")
                }
                _ => {}
            }
            Ok(None)
        })();
        if let Some(result) = result.transpose() {
            let _ = tx.send(result);
        }
    });
    let id = player.load(file.to_str().context("路径不是 UTF-8")?)?;
    ensure!(
        done.recv_timeout(common::TIMEOUT)?? == id,
        "结束事件来自其他会话"
    );
    Ok(())
}
