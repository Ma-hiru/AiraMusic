use anyhow::{Context, Result};
use audio_engine::{
    decoder::{self, DecoderAudio},
    playback, source,
};
use reqwest::Client;
use tokio_util::sync::CancellationToken;

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let url = args
        .next()
        .and_then(|arg| arg.into_string().ok())
        .context("用法：cargo run --example play_http -- <HTTP 或 HTTPS 音频地址>")?;
    anyhow::ensure!(args.next().is_none(), "只需提供一个音频地址");

    let client = Client::builder().build()?;
    let cancellation = CancellationToken::new();
    let reader = source::open(
        source::SourceAudioInput::Http {
            url,
            client: &client,
            headers: Vec::new(),
            format_hint: None,
        },
        &cancellation,
    )
    .await?;

    // 响应体由 Tokio 异步下载，Symphonia 通过同步读取接口消费网络数据。
    // 在阻塞线程完成探测、解码和播放，等待数据或缓冲空位时 Tokio 可以继续处理请求。
    tokio::task::spawn_blocking(move || -> Result<()> {
        let mut decoder = decoder::SymphoniaDecoder::open(reader)?;
        playback::play(|| decoder.next_pcm())
    })
    .await??;

    println!("播放完成");
    Ok(())
}
