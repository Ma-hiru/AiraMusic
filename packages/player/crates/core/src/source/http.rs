use super::model::{HttpAudioFile, SourceAudioFormatHint, SourceAudioReader, SourceReadProgress};
use crate::error::SourceError;
use bytes::Bytes;
use reqwest::header::{
    ACCEPT_ENCODING, CONTENT_ENCODING, CONTENT_RANGE, CONTENT_TYPE, ETAG, HeaderMap, HeaderValue,
    IF_RANGE, RANGE,
};
use reqwest::{Client, Response, StatusCode, Url};
use std::path::Path;
use std::sync::Arc;
use tokio::{runtime::Handle, sync::mpsc};
use tokio_util::sync::CancellationToken;

/// http read chunk 大小
const CHUNK_SIZE: usize = 32 * 1024;
/// mpsc 的 channel 大小；同时也是网络预读窗口（32 * 32KB ≈ 1MB）
const QUEUE_CAPACITY: usize = 32;

pub(super) type HttpBodyReceiver = mpsc::Receiver<Result<Bytes, SourceError>>;

pub(super) async fn open(
    client: &Client,
    url: &str,
    headers: Vec<(String, String)>,
    mut format_hint: SourceAudioFormatHint,
    cancellation: &CancellationToken,
) -> anyhow::Result<SourceAudioReader> {
    let mut request = headers
        .into_iter()
        .fold(client.get(url), |request, (name, value)| {
            request.header(name, value)
        })
        .build()
        .map_err(|error| SourceError::HttpRequest(error.without_url()))?;

    let mut headers = std::mem::take(request.headers_mut());
    headers.remove(RANGE);
    headers.remove(IF_RANGE);
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));

    let request = HttpRequest {
        client: client.clone(),
        url: request.url().clone(),
        headers,
    };

    let (response, range) = match request.get(Some(0), None).await {
        Ok(response) if response.status() == StatusCode::PARTIAL_CONTENT => {
            let range = ContentRange::read(&response, 0)?;
            if let Some(len) = range.total {
                (response, Some((range, len)))
            } else {
                // 没有总长度时无法确定分段何时结束，改用普通 GET 获取完整响应
                drop(response);
                (request.get_full().await?, None)
            }
        }
        Ok(response) => (response, None),
        Err(SourceError::HttpStatus(StatusCode::RANGE_NOT_SATISFIABLE)) => {
            (request.get_full().await?, None)
        }
        Err(error) => return Err(error.into()),
    };

    format_hint.try_extension_from_path(Path::new(response.url().path()));
    format_hint.try_extension_from_path(Path::new(request.url.path()));
    format_hint.try_mine_from_headers(response.headers());

    let total = match &range {
        Some((_range, len)) => Some(*len),
        None => response.content_length(),
    };
    let progress = Some(SourceReadProgress::new(total));

    let (range_source, receiver, byte_len) = match range {
        Some((range, len)) => {
            let source = HttpRangeSource {
                request,
                total: len,
                etag: strong_etag(response.headers()),
                runtime: Handle::current(),
                progress: progress.clone(),
            };
            let receiver = spawn_read_range_response(
                response,
                Some((source.clone(), range)),
                cancellation,
                progress.clone(),
                0,
            );
            (Some(source), receiver, Some(len))
        }
        None => {
            let len = response.content_length();
            (
                None,
                spawn_read_range_response(response, None, cancellation, progress.clone(), 0),
                len,
            )
        }
    };
    let http_file = HttpAudioFile::new(receiver, byte_len, range_source, cancellation.clone());

    Ok(SourceAudioReader {
        media_source: Box::new(http_file),
        format_hint,
        progress,
    })
}

/// 请求记录
#[derive(Clone)]
struct HttpRequest {
    client: Client,
    url: Url,
    headers: HeaderMap,
}
impl HttpRequest {
    async fn get_full(&self) -> Result<Response, SourceError> {
        let response = self.get(None, None).await?;
        if response.status() == StatusCode::PARTIAL_CONTENT {
            return Err(SourceError::InvalidContentRange);
        }
        Ok(response)
    }

    async fn get(
        &self,
        position: Option<u64>,
        etag: Option<&HeaderValue>,
    ) -> Result<Response, SourceError> {
        let mut request = self
            .client
            .get(self.url.clone())
            .headers(self.headers.clone());

        if let Some(position) = position {
            request = request.header(RANGE, format!("bytes={position}-"));
        }
        if let Some(etag) = etag {
            request = request.header(IF_RANGE, etag.clone());
        }

        let response = request
            .send()
            .await
            .map_err(|error| SourceError::HttpRequest(error.without_url()))?;

        if !response.status().is_success() {
            return Err(SourceError::HttpStatus(response.status()));
        }

        Ok(response)
    }
}

/// 某次返回的Range信息
#[derive(Clone, Copy)]
struct ContentRange {
    start: u64,
    /// 排他上界
    /// [start, end] -> [start, end+1) -> [start, end_exclusive)
    end_exclusive: u64,
    total: Option<u64>,
}
impl ContentRange {
    fn read(response: &Response, expected_start: u64) -> Result<Self, SourceError> {
        let headers = response.headers();

        // 我们只发送了单个Range，规范下不会出现这种情况，这里属于防御性检查
        let multipart = headers
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("multipart/byteranges"));

        // 同上
        let encoded = headers
            .get_all(CONTENT_ENCODING)
            .iter()
            .any(|value| !value.as_bytes().eq_ignore_ascii_case(b"identity"));

        if multipart || encoded {
            return Err(SourceError::InvalidContentRange);
        }

        let mut ranges = headers.get_all(CONTENT_RANGE).iter();
        let range = ranges
            .next()
            .and_then(|value| value.to_str().ok())
            .and_then(Self::parse)
            .ok_or(SourceError::InvalidContentRange)?;
        // 同上
        if ranges.next().is_some() {
            return Err(SourceError::InvalidContentRange);
        }

        if range.start != expected_start {
            return Err(SourceError::UnexpectedHttpRangeStart {
                expected: expected_start,
                actual: range.start,
            });
        }

        // 如果实际长度不等于Content-Range声明长度报错，理由同上
        if response
            .content_length()
            .is_some_and(|len| len != range.len())
        {
            return Err(SourceError::HttpRangeLength);
        }

        Ok(range)
    }

    /// 只接受 bytes 单位
    /// Content-Range: bytes <start>-<end>/<total-size>
    fn parse(value: &str) -> Option<Self> {
        let decimal = |value: &str| -> Option<u64> {
            if !value.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            value.parse().ok()
        };

        let (unit, range) = value.split_once(' ')?;
        if !unit.eq_ignore_ascii_case("bytes") {
            return None;
        }

        let (range, total) = range.split_once('/')?;
        let (start, last) = range.split_once('-')?;
        let start = decimal(start)?;
        let end_exclusive = decimal(last)?.checked_add(1)?;
        let total = if total == "*" {
            None
        } else {
            Some(decimal(total)?)
        };

        if end_exclusive <= start || total.is_some_and(|total| end_exclusive > total) {
            return None;
        }

        Some(Self {
            start,
            end_exclusive,
            total,
        })
    }

    fn len(&self) -> u64 {
        self.end_exclusive - self.start
    }
}

/// 保存请求信息，以便于获取后续的Range数据
#[derive(Clone)]
pub(super) struct HttpRangeSource {
    request: HttpRequest,
    total: u64,
    etag: Option<HeaderValue>,
    runtime: Handle,
    progress: Option<Arc<SourceReadProgress>>,
}
impl HttpRangeSource {
    pub(super) fn total(&self) -> u64 {
        self.total
    }

    /// 同步版本
    pub(super) fn open_at(
        &self,
        position: u64,
        cancellation: &CancellationToken,
    ) -> Result<HttpBodyReceiver, SourceError> {
        self.runtime.block_on(async {
            let (response, range) = cancellation
                .run_until_cancelled(self.get_range(position))
                .await
                .ok_or(SourceError::Cancelled)??;
            let generation = self
                .progress
                .as_ref()
                .map_or(0, |progress| progress.reset(position));
            Ok(spawn_read_range_response(
                response,
                Some((self.clone(), range)),
                cancellation,
                self.progress.clone(),
                generation,
            ))
        })
    }

    async fn get_range(&self, position: u64) -> Result<(Response, ContentRange), SourceError> {
        let response = self.request.get(Some(position), self.etag.as_ref()).await?;
        if response.status() != StatusCode::PARTIAL_CONTENT {
            return Err(SourceError::HttpRangeUnsupported(position));
        }

        let range = ContentRange::read(&response, position)?;
        if range.total != Some(self.total)
            || self
                .etag
                .as_ref()
                .zip(response.headers().get(ETAG))
                .is_some_and(|(expected, actual)| expected != actual)
        {
            return Err(SourceError::HttpRangeChanged);
        }

        Ok((response, range))
    }
}

/// 判断是否为强Etag
fn strong_etag(headers: &HeaderMap) -> Option<HeaderValue> {
    headers
        .get(ETAG)
        .filter(|etag| {
            let etag = etag.as_bytes();
            etag.len() >= 2 && etag.starts_with(b"\"") && etag.ends_with(b"\"")
        })
        .cloned()
}

/// 在tokio异步任务中读取response （range） body
fn spawn_read_range_response(
    response: Response,
    range: Option<(HttpRangeSource, ContentRange)>,
    cancellation: &CancellationToken,
    progress: Option<Arc<SourceReadProgress>>,
    generation: u64,
) -> HttpBodyReceiver {
    let (sender, receiver) = mpsc::channel(QUEUE_CAPACITY);
    let cancellation = cancellation.clone();

    tokio::spawn(async move {
        tokio::select! {
            biased;
            _ = cancellation.cancelled() => {},
            _ = sender.closed() => {},
            _ = async {
                if let Err(error) = read_range_response(
                    response,
                    range,
                    &sender,
                    progress.as_deref(),
                    generation,
                ).await {
                    let _ = sender.send(Err(error)).await;
                }
            } => {},
        }
    });

    receiver
}

/// 持续读取（range） response
async fn read_range_response(
    mut response: Response,
    range: Option<(HttpRangeSource, ContentRange)>,
    sender: &mpsc::Sender<Result<Bytes, SourceError>>,
    progress: Option<&SourceReadProgress>,
    generation: u64,
) -> Result<(), SourceError> {
    let Some((source, mut range)) = range else {
        return streaming_read_body(response, None, sender, progress, generation, 0).await;
    };
    loop {
        streaming_read_body(
            response,
            Some(range.len()),
            sender,
            progress,
            generation,
            range.start,
        )
        .await?;
        if range.end_exclusive == source.total() || sender.is_closed() {
            return Ok(());
        }
        (response, range) = source.get_range(range.end_exclusive).await?;
    }
}

/// 单独读取某一次返回response body
async fn streaming_read_body(
    mut response: Response,
    mut expected_size: Option<u64>,
    sender: &mpsc::Sender<Result<Bytes, SourceError>>,
    progress: Option<&SourceReadProgress>,
    generation: u64,
    base: u64,
) -> Result<(), SourceError> {
    let mut read = 0u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| SourceError::HttpBody(error.without_url()))?
    {
        if let Some(remaining) = &mut expected_size {
            *remaining = remaining
                .checked_sub(chunk.len() as u64)
                .ok_or(SourceError::HttpRangeLength)?;
        }
        read += chunk.len() as u64;
        if let Some(progress) = progress {
            progress.publish(generation, base + read);
        }
        if chunk.len() <= CHUNK_SIZE {
            if !chunk.is_empty() && sender.send(Ok(chunk)).await.is_err() {
                return Ok(());
            }
        } else {
            // 复制超大的数据块，避免队列中的切片一直持有整个响应块。
            for bytes in chunk.chunks(CHUNK_SIZE) {
                if sender
                    .send(Ok(Bytes::copy_from_slice(bytes)))
                    .await
                    .is_err()
                {
                    return Ok(());
                }
            }
        }
    }

    // 声明的len和读取的len不一致
    if expected_size.is_some_and(|remaining| remaining != 0) {
        return Err(SourceError::HttpRangeLength);
    }

    Ok(())
}
