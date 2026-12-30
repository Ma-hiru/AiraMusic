//! cargo run --example player -- [选项] <音频文件路径或 URL>
//! 完整播放器示例：枚举设备、指定输出设备、播放本地文件或 HTTP(S) 直链，并可设置音量。
use anyhow::{Context, Result, bail, ensure};
use mpv::{MpvPlayer, MpvPlayerEvent as Event, MpvPlayerOutput as Output};
use std::{env, time::Duration};

const HELP: &str = "\
用法：cargo run --example player -- [选项] <音频文件路径或 URL>

选项：
  --list-devices            列出可用输出设备后退出，不播放
  --device <ID 或唯一名称>   指定输出设备；不指定时跟随系统默认
  --null                    使用空输出，不出声，只验证解码与事件
  --volume <0.0-1.0>        播放前设置音量
  -h, --help                显示本帮助

示例：
  cargo run --example player -- --list-devices
  cargo run --example player -- ./song.flac
  cargo run --example player -- --device coreaudio:... --volume 0.4 https://example.com/song.mp3
  cargo run --example player -- --null --volume 0.5 ./song.flac
";

enum Action {
    Help,
    ListDevices,
    Play(PlayOptions),
}

struct PlayOptions {
    source: String,
    output: Output,
    volume: Option<f32>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    match parse(env::args().skip(1))? {
        Action::Help => {
            print!("{HELP}");
            Ok(())
        }
        Action::ListDevices => list_devices(),
        Action::Play(options) => play(options).await,
    }
}

fn parse(args: impl IntoIterator<Item = String>) -> Result<Action> {
    let mut it = args.into_iter();
    let mut list_devices = false;
    let mut device: Option<String> = None;
    let mut null = false;
    let mut volume: Option<f32> = None;
    let mut source: Option<String> = None;

    while let Some(arg) = it.next() {
        match arg.as_str() {
            "-h" | "--help" => return Ok(Action::Help),
            "--list-devices" => list_devices = true,
            "--null" => {
                ensure!(device.is_none(), "--null 不能与 --device 同时使用");
                null = true;
            }
            "--device" => {
                ensure!(!null, "--null 不能与 --device 同时使用");
                ensure!(device.is_none(), "--device 只能指定一次");
                let value = it.next().context("--device 缺少设备 ID 或名称")?;
                ensure!(!value.trim().is_empty(), "--device 需要设备 ID 或名称");
                device = Some(value);
            }
            "--volume" => {
                ensure!(volume.is_none(), "--volume 只能指定一次");
                let value = it.next().context("--volume 缺少音量值")?;
                let parsed: f32 = value.parse().with_context(|| {
                    format!("无效的音量值 {value:?}，应为 0.0 到 1.0 之间的小数")
                })?;
                ensure!(
                    parsed.is_finite() && (0.0..=1.0).contains(&parsed),
                    "音量必须在 0.0 到 1.0 之间，实际为 {value}"
                );
                volume = Some(parsed);
            }
            "--" => {
                for value in it.by_ref() {
                    push_source(&mut source, value)?;
                }
            }
            _ if arg.starts_with('-') => {
                bail!("未知选项 {arg}，路径以 - 开头时请放在 -- 之后，或用 --help 查看用法")
            }
            _ => push_source(&mut source, arg)?,
        }
    }

    if list_devices {
        ensure!(
            device.is_none() && !null && volume.is_none() && source.is_none(),
            "--list-devices 不能与其他参数同时使用"
        );
        return Ok(Action::ListDevices);
    }

    let source = source.context("缺少要播放的音频文件路径或 URL，使用 --help 查看用法")?;
    // 显式设备名和空输出在构造播放器时解析，选择不存在或重名的设备会直接报错。
    let output = if null {
        Output::Null
    } else if let Some(key) = device {
        Output::Device(key)
    } else {
        Output::System
    };
    Ok(Action::Play(PlayOptions {
        source,
        output,
        volume,
    }))
}

fn push_source(source: &mut Option<String>, value: String) -> Result<()> {
    ensure!(!value.is_empty(), "音频路径或 URL 不能为空");
    ensure!(
        source.is_none(),
        "只能指定一个音频路径或 URL，多余的参数：{value}"
    );
    *source = Some(value);
    Ok(())
}

fn list_devices() -> Result<()> {
    let devices = Output::output_devices()?;
    for device in &devices {
        let marker = if device.is_default { "*" } else { " " };
        println!("{marker} {}\t{}", device.name, device.id);
    }
    println!("共 {} 个输出设备，* 表示系统默认", devices.len());
    Ok(())
}

fn describe_output(output: &Output) -> String {
    match output {
        Output::System => "跟随系统默认".into(),
        Output::Null => "空输出（不出声）".into(),
        Output::Device(key) => format!("指定设备 {key}"),
    }
}

fn format_time(value: Duration) -> String {
    let seconds = value.as_secs_f64();
    format!(
        "{:02}:{:04.1}",
        (seconds / 60.0).floor() as u64,
        seconds % 60.0
    )
}

async fn play(options: PlayOptions) -> Result<()> {
    let requested = options.output.clone();
    let mut player = MpvPlayer::with_output(options.output)
        .with_context(|| format!("无法初始化播放器，输出：{}", describe_output(&requested)))?;
    println!("输出：{}", describe_output(&player.output()));

    if let Some(volume) = options.volume {
        player.set_volume(volume)?;
        println!(
            "音量：{:.0}%（设置值 {volume:.2}）",
            player.volume()? * 100.0
        );
    }

    // load 只表示 mpv 已接受命令，打开失败会以 Error 事件异步返回；
    // 本地文件与 HTTP(S) 直链都交给同一个入口。
    println!("音源：{}", options.source);
    let id = player.load(&options.source)?;
    let mut total: Option<Duration> = None;
    let mut last_second = None;

    loop {
        match player.next_event().await {
            Event::Loaded(current) if current == id => println!("音频已加载"),
            Event::DurationChange {
                id: current,
                duration,
            } if current == id => {
                total = Some(duration);
                println!("时长：{}", format_time(duration));
            }
            Event::Play(current) if current == id => println!("播放中"),
            Event::Pause(current) if current == id => println!("已暂停"),
            Event::Waiting(current) if current == id => println!("缓冲中"),
            Event::TimeUpdate {
                id: current,
                position,
            } if current == id => {
                // mpv 会高频推送进度，只在跨秒时打印一行，避免刷屏。
                let second = position.as_secs();
                if last_second != Some(second) {
                    last_second = Some(second);
                    match total {
                        Some(total) => {
                            println!("位置：{} / {}", format_time(position), format_time(total))
                        }
                        None => println!("位置：{}", format_time(position)),
                    }
                }
            }
            Event::Ended(current) if current == id => {
                println!("播放完成");
                return Ok(());
            }
            Event::Error { id: current, error } if current == id => {
                return Err(anyhow::Error::from(error).context("播放失败"));
            }
            Event::Stopped {
                id: current,
                reason,
            } if current == id => bail!("播放中止，原因：{reason:?}"),
            Event::QueueOverflow => bail!("事件队列溢出，无法继续跟踪播放状态"),
            Event::Shutdown => bail!("播放器已退出"),
            _ => {}
        }
    }
}
