mod http;
mod local;
mod model;

pub use model::*;

/// 异步打开音源
///
/// 在阻塞线程中读取返回的音源或执行 Seek，例如通过 `tokio::task::spawn_blocking`。
/// HTTP 音源的 Range 和 If-Range 请求头由 Source 根据字节位置生成。
pub async fn open(
    input: SourceAudioInput<'_>,
    cancellation: &tokio_util::sync::CancellationToken,
) -> anyhow::Result<SourceAudioReader> {
    cancellation
        .run_until_cancelled(async {
            match input {
                SourceAudioInput::Local { path, format_hint } => {
                    local::open(&path, format_hint.unwrap_or_default()).await
                }
                SourceAudioInput::Http {
                    client,
                    url,
                    headers,
                    format_hint,
                } => {
                    http::open(
                        client,
                        &url,
                        headers,
                        format_hint.unwrap_or_default(),
                        cancellation,
                    )
                    .await
                }
            }
        })
        .await
        .ok_or(crate::error::SourceError::Cancelled)?
}
