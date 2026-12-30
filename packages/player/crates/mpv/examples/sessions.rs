//! cargo run --example sessions
//! 同一实例连续打开失败文件、有效文件，再切换到相同路径。通过会话 ID 区分事件。
mod common;

use anyhow::{Context, Result, bail, ensure};
use mpv::{MpvPlayer, MpvPlayerEvent as Event, MpvPlayerOutput};
use tokio::time::timeout;

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    timeout(common::TIMEOUT, run())
        .await
        .context("等待会话结束超时")?
}

async fn run() -> Result<()> {
    let file = common::wav(0, 0)?;
    let path = file.to_str().context("路径不是 UTF-8")?;
    let mut player = MpvPlayer::with_output(MpvPlayerOutput::Null)?;
    // load 成功只代表已提交命令。文件不存在时，错误会通过事件异步到达。
    let missing = player.load(&format!("{path}.missing"))?;
    let mut first = None;
    let mut second = None;
    let mut stopped = false;

    loop {
        let event = player.next_event().await;
        if !matches!(event, Event::TimeUpdate { .. }) {
            println!("{event:?}");
        }
        match event {
            Event::Error { id, .. } if id == missing => first = Some(player.load(path)?),
            Event::Play(id) if Some(id) == first && second.is_none() => {
                let next = player.load(path)?;
                ensure!(id != next, "重复加载使用了相同会话 ID");
                second = Some(next);
            }
            Event::Stopped { id, .. } if Some(id) == first => stopped = true,
            Event::Ended(id) if Some(id) == second => {
                ensure!(stopped, "缺少第一首的 Stopped 事件");
                return Ok(());
            }
            Event::Ended(_)
            | Event::Stopped { .. }
            | Event::Error { .. }
            | Event::Shutdown
            | Event::QueueOverflow => bail!("意外的会话事件 {event:?}"),
            _ => {}
        }
    }
}
