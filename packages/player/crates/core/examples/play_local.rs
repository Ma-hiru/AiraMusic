use anyhow::{Context, Result};
use audio_engine::{
    decoder::{DecoderAudio, SymphoniaDecoder},
    playback, source,
};
use std::path::PathBuf;
use tokio_util::sync::CancellationToken;

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mut options = playback::PlaybackOptions::default();
    let mut path = None;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--list-devices") => {
                for device in playback::output_devices()? {
                    let default = if device.is_default { " [默认]" } else { "" };
                    println!("{}\t{}{}", device.id, device.name, default);
                }
                return Ok(());
            }
            Some("--device") => {
                options.device_id = Some(
                    args.next()
                        .and_then(|value| value.into_string().ok())
                        .context("--device 需要一个设备 ID")?,
                );
            }
            Some("--volume") => {
                options.volume = args
                    .next()
                    .and_then(|value| value.into_string().ok())
                    .context("--volume 需要一个数值")?
                    .parse()
                    .context("无法解析 --volume")?;
            }
            _ if path.is_none() => path = Some(PathBuf::from(arg)),
            _ => anyhow::bail!("无法识别的参数 {arg:?}"),
        }
    }
    let path = path.context(
        "用法：play_local [--device <ID>] [--volume <0.0-1.0>] <音频文件> | --list-devices",
    )?;
    let cancellation = CancellationToken::new();
    let reader = source::open(
        source::SourceAudioInput::Local {
            path,
            format_hint: None,
        },
        &cancellation,
    )
    .await?;

    // 打开音源使用异步接口。探测、解码和等待播放完成都有同步等待，
    // 收到 reader 后，把整条消费链路交给阻塞线程。
    tokio::task::spawn_blocking(move || -> Result<()> {
        let mut decoder = SymphoniaDecoder::open(reader)?;
        playback::play_with_options(options, || decoder.next_pcm())
    })
    .await??;

    println!("播放完成");
    Ok(())
}
