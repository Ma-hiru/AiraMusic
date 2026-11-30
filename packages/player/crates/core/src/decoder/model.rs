use crate::pcm::PcmBlock;
use crate::source::SourceAudioReader;
use std::time::Duration;

pub trait DecoderAudio
where
    Self: Sized,
{
    fn open(source: SourceAudioReader) -> anyhow::Result<Self>;

    /// 返回当前音轨的时长；媒体未提供时长时返回 `None`；单位 nano
    fn duration(&self) -> Option<Duration>;

    fn is_seekable(&self) -> bool;

    /// 相对于音轨起点定位（考虑 Preroll）
    /// 下一个 PCM 块从 `position` 处或之后开始
    /// 定位到已知的音轨结尾会产生 EOF
    fn seek(&mut self, position: Duration) -> anyhow::Result<()>;

    /// 解码下一个音频块
    /// 音轨结束时返回 `None`
    fn next_pcm(&mut self) -> anyhow::Result<Option<PcmBlock>>;
}
