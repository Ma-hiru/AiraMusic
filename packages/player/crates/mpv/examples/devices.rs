//! cargo run --example devices [-- --default | "设备 ID 或唯一名称"]
//! 无参数只枚举设备。指定输出时，从 Null 切换到目标设备，播放一秒静音。
mod common;

use anyhow::{Context, Result, bail, ensure};
use mpv::{MpvPlayer, MpvPlayerEvent as Event, MpvPlayerOutput as Output};
use tokio::time::timeout;

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let devices = Output::output_devices()?;
    for device in &devices {
        let marker = if device.is_default { "*" } else { " " };
        println!("{marker} {}\t{}", device.name, device.id);
    }
    let args: Vec<_> = std::env::args().skip(1).collect();
    let output = match args.as_slice() {
        [] => {
            println!("找到 {} 个输出设备，* 表示系统默认设备", devices.len());
            return Ok(());
        }
        // 显式选择当前的默认设备 ID，演示从 CPAL 的设备描述转换到播放配置。
        [flag] if flag == "--default" => devices
            .into_iter()
            .find(|d| d.is_default)
            .context("未找到系统默认输出设备")?
            .into(),
        [key] => Output::Device(key.clone()),
        _ => bail!("请传入 --default、设备 ID 或唯一名称"),
    };

    let file = common::wav(0, 0)?;
    let mut player = MpvPlayer::with_output(Output::Null)?;
    let id = player.load(file.to_str().context("路径不是 UTF-8")?)?;
    timeout(common::TIMEOUT, async {
        let mut switched = false;
        loop {
            match player.next_event().await {
                Event::Play(current) if current == id && !switched => {
                    player.set_output(output.clone())?;
                    switched = true;
                    ensure!(player.output() == output, "保存的设备配置与所选设备不一致");
                    println!("已提交输出切换请求，等待播放完成");
                }
                Event::Ended(current) if current == id => {
                    ensure!(switched, "未触发设备切换");
                    println!("静音播放完成");
                    return Ok(());
                }
                Event::Error { error, .. } => return Err(error.into()),
                e @ (Event::Stopped { .. } | Event::QueueOverflow | Event::Shutdown) => {
                    bail!("{e:?}")
                }
                _ => {}
            }
        }
    })
    .await
    .context("等待播放完成超时")?
}
