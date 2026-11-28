use super::http::{HttpBodyReceiver, HttpRangeSource};
use crate::error::SourceError;
use bytes::{Buf, Bytes};
use reqwest::Client;
use reqwest::header::{CONTENT_TYPE, HeaderMap};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use symphonia::core::io::MediaSource;
use tokio_util::sync::CancellationToken;

/// Source 模块对外输出的Reader
pub struct SourceAudioReader {
    pub media_source: Box<dyn MediaSource>,
    pub format_hint: SourceAudioFormatHint,
    /// 已下载字节进度；用于把网络预读换算成进度条上的缓冲区间
    pub progress: Option<Arc<SourceReadProgress>>,
}

/// 音源读取进度快照
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SourceReadSnapshot {
    /// 已下载到的绝对字节位置（排他）
    pub downloaded: u64,
    /// 音源总字节数
    pub total: Option<u64>,
}

#[derive(Debug, Default)]
struct SourceReadState {
    downloaded: u64,
    /// 定位会重建 HTTP 响应，用代号忽略旧响应的延迟上报
    generation: u64,
}

/// 音源读取进度：记录预读到了哪个字节位置。 \
/// 播放器只按需解码，HTTP 队列的大小就是实际的预读窗口。
#[derive(Debug)]
pub struct SourceReadProgress {
    state: Mutex<SourceReadState>,
    total: Option<u64>,
}

impl SourceReadProgress {
    pub fn new(total: Option<u64>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(SourceReadState::default()),
            total,
        })
    }

    /// 本地文件：整段音频可直接读取
    pub fn complete(total: u64) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(SourceReadState {
                downloaded: total,
                generation: 0,
            }),
            total: Some(total),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, SourceReadState> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// 定位后从新位置重新累计，返回新的读取代号
    pub fn reset(&self, position: u64) -> u64 {
        let mut state = self.lock();
        state.generation = state.generation.wrapping_add(1);
        state.downloaded = position;
        state.generation
    }

    /// 上报一次读取结果；旧代号的响应会被忽略
    pub fn publish(&self, generation: u64, position: u64) {
        let mut state = self.lock();
        if state.generation != generation {
            return;
        }
        state.downloaded = state.downloaded.max(position);
    }

    pub fn snapshot(&self) -> SourceReadSnapshot {
        let state = self.lock();
        SourceReadSnapshot {
            downloaded: state.downloaded,
            total: self.total,
        }
    }
}

/// Source 模块对外的输入Input
pub enum SourceAudioInput<'a> {
    Local {
        path: PathBuf,
        format_hint: Option<SourceAudioFormatHint>,
    },
    Http {
        url: String,
        client: &'a Client,
        headers: Vec<(String, String)>,
        format_hint: Option<SourceAudioFormatHint>,
    },
}

/// Source 模块对外的用于探测格式的可选提示
/// 解码器仍会实际检查源字节
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SourceAudioFormatHint {
    pub extension: Option<String>,
    pub mime: Option<String>,
}
impl SourceAudioFormatHint {
    /// 如果 self.extension = None, 尝试使用path的后缀拓展名
    pub(super) fn try_extension_from_path(&mut self, path: &Path) {
        if self.extension.is_none() {
            self.extension = path
                .extension()
                .and_then(|e| e.to_str().map(str::to_ascii_lowercase))
        }
    }

    /// 如果 self.mime = None, 尝试使用headers的CONTENT_TYPE
    pub(super) fn try_mine_from_headers(&mut self, headers: &HeaderMap) {
        if self.mime.is_none() {
            self.mime = headers
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(|c| c.split(';').next())
                .map(|m| m.trim())
                .map(str::to_ascii_lowercase);
        }
    }
}

/// Source 模块对内的Reader来源之一（http）
/// - Local -> File （symphonia 实现 impl MediaSource）
/// - Http -> HttpFile （source 模块本地实现 impl MediaSource）
///
/// MediaSource: io::Read + io::Seek + Send + Sync
pub(super) struct HttpAudioFile {
    receiver: Option<HttpBodyReceiver>,
    /// 内部缓冲区
    chunk: Bytes,
    byte_len: Option<u64>,
    position: u64,
    /// 如果是Range，会传入Source
    range_source: Option<HttpRangeSource>,
    cancellation: CancellationToken,
}
impl HttpAudioFile {
    pub(super) fn new(
        receiver: HttpBodyReceiver,
        byte_len: Option<u64>,
        range_source: Option<HttpRangeSource>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            receiver: Some(receiver),
            chunk: Bytes::new(),
            byte_len,
            position: 0,
            range_source,
            cancellation,
        }
    }
}
impl Read for HttpAudioFile {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        // Ok(0) 只有两种合法含义 —— 读到 EOF，或者 buf 长度为 0
        if buf.is_empty() {
            return Ok(0);
        }

        if self.cancellation.is_cancelled() {
            return Err(io::Error::other(SourceError::Cancelled));
        }

        if self.chunk.is_empty() {
            let Some(receiver) = &mut self.receiver else {
                return Ok(0);
            };
            let next = receiver.blocking_recv();
            // 取消操作会关闭发送端，并唤醒阻塞中的读取者
            if self.cancellation.is_cancelled() {
                return Err(io::Error::other(SourceError::Cancelled));
            }

            match next {
                Some(Ok(chunk)) => self.chunk = chunk,
                Some(Err(error)) => {
                    self.receiver = None;
                    return Err(io::Error::other(error));
                }
                None => {
                    self.receiver = None;
                    return Ok(0);
                }
            }
        }

        let len = buf.len().min(self.chunk.len());
        self.chunk.copy_to_slice(&mut buf[..len]);
        self.position += len as u64;

        Ok(len)
    }
}
impl Seek for HttpAudioFile {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        // 没有RangeSource，不能seek，seekable = false
        // 这里的seek和RangeSource有关，所以使用range_source.total()
        let range_source = self
            .range_source
            .as_ref()
            .ok_or(io::ErrorKind::Unsupported)?;
        if self.cancellation.is_cancelled() {
            return Err(io::Error::other(SourceError::Cancelled));
        }

        if from == SeekFrom::Current(0) {
            return Ok(self.position);
        }
        let position = match from {
            SeekFrom::Start(position) => Some(position),
            SeekFrom::Current(offset) => self.position.checked_add_signed(offset),
            SeekFrom::End(offset) => range_source.total().checked_add_signed(offset),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        // 目标位置就等于当前位置，而且现有的流还能用（或者本来就不需要流）
        if position == self.position
            && (self.receiver.is_some() || position >= range_source.total())
        {
            return Ok(position);
        }

        let receiver = if position < range_source.total() {
            Some(
                range_source
                    .open_at(position, &self.cancellation)
                    .map_err(io::Error::other)?,
            )
        } else {
            None
        };

        // 新响应通过校验后再丢弃旧流，定位失败时保留当前位置和缓冲。
        self.receiver = receiver;
        self.chunk = Bytes::new();
        self.position = position;

        Ok(position)
    }
}
impl MediaSource for HttpAudioFile {
    fn is_seekable(&self) -> bool {
        self.range_source.is_some()
    }

    fn byte_len(&self) -> Option<u64> {
        self.byte_len
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_stale_generation_after_seek() {
        let progress = SourceReadProgress::new(Some(1000));
        progress.publish(0, 320);
        assert_eq!(progress.snapshot().downloaded, 320);

        let generation = progress.reset(400);
        assert_eq!(progress.snapshot().downloaded, 400);

        // 定位前启动的响应晚到，不能把进度推回旧位置
        progress.publish(0, 900);
        assert_eq!(progress.snapshot().downloaded, 400);

        progress.publish(generation, 800);
        assert_eq!(progress.snapshot().downloaded, 800);
    }

    #[test]
    fn completed_source_reports_whole_file() {
        let snapshot = SourceReadProgress::complete(2048).snapshot();
        assert_eq!(snapshot.downloaded, 2048);
        assert_eq!(snapshot.total, Some(2048));
    }
}
