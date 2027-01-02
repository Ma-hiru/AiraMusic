mod event;
mod pcm;

use crate::device::MpvPlayerOutput;
use rsmpv::{EndFileReason, Error, Mpv, Node, Result};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

pub use event::*;
pub use pcm::*;

pub struct MpvPlayer {
    mpv: Arc<Mpv>,
    events: MpvPlayerEventRegistry,
    pcm: MpvPlayerPcmRegistry,
    output: Mutex<MpvPlayerOutput>,
}
impl MpvPlayer {
    pub fn new() -> Result<Self> {
        Self::with_output(MpvPlayerOutput::System)
    }

    pub fn with_output(output: MpvPlayerOutput) -> Result<Self> {
        tracing::info!(target: "player::startup", "创建 libmpv 实例并配置播放选项");
        // 在 initialize 前关闭视频轨和外部文件自动加载，带封面的音乐也不会弹出窗口
        let builder = Mpv::builder()?
            .set_property("vid", "no")?
            .set_property("autoload-files", false)?
            .set_property("access-references", false)?;
        // 音源由上层解析，禁止 mpv 自动启动外部下载器。没有编入 Lua 的构建
        // 不提供 ytdl 选项。通过 Handle 借用 builder，忽略这一种错误后仍能继续初始化。
        match rsmpv::Handle::set_property(&builder, "ytdl", false) {
            Ok(()) | Err(Error::PropertyNotFound) => {}
            Err(error) => return Err(error),
        }
        // 统一走 audio-device，避免把 ao 固定为 null 后运行中切不回真实设备。
        tracing::info!(target: "player::startup", "解析音频输出设备");
        let builder = builder.set_property("audio-device", output.resolve()?)?;
        tracing::info!(target: "player::startup", "调用 mpv_initialize");
        let mpv = Arc::new(builder.build()?);
        tracing::info!(target: "player::startup", "注册 mpv 事件监听");
        let events = MpvPlayerEventRegistry::start(mpv.clone())?;

        Ok(Self {
            mpv,
            events,
            pcm: MpvPlayerPcmRegistry::default(),
            output: Mutex::new(output),
        })
    }

    pub fn output(&self) -> MpvPlayerOutput {
        self.output.lock().unwrap().clone()
    }

    /// 修改当前实例的输出。命令返回表示已接受配置，设备真正打开失败会异步报告。
    pub fn set_output(&self, output: MpvPlayerOutput) -> Result<()> {
        let target = output.resolve()?;

        let mut current = self.output.lock().unwrap();
        self.mpv.set_property("audio-device", target)?;
        *current = output;

        Ok(())
    }

    /// 同一个播放器只保留最近注册的监听。回调中若需要控制播放器，请捕获 Weak。
    pub fn on_event(&self, callback: impl Fn(MpvPlayerEvent) + Send + Sync + 'static) {
        self.events.listen(Some(Arc::new(callback)));
    }

    pub fn clear_event_callback(&self) {
        self.events.listen(None);
    }

    pub fn on_pcm(&self, callback: impl Fn(MpvPlayerPcmFrame<'_>) + Send + 'static) -> Result<()> {
        self.pcm.listen(&self.mpv, callback)
    }

    pub fn clear_pcm_callback(&self) {
        self.pcm.clear(&self.mpv);
    }

    /// 替换当前音源，保留暂停状态。支持本地路径和 HTTP(S) 音频直链。
    /// 返回值仅表示 mpv 接受了命令，实际打开结果由 Loaded 或 Error 通知。
    pub fn load(&self, source: &str) -> Result<MpvPlayerSessionID> {
        if source.is_empty() {
            return Err(Error::InvalidParameter);
        }
        // 分开传参，避免带空格、引号或特殊字符的路径被当作 mpv 命令解析。
        let Node::Map(fields) = self.mpv.command_ret(&["loadfile", source, "replace"])? else {
            return Err(Error::Command);
        };
        fields
            .into_iter()
            .find_map(|(key, value)| match value {
                Node::Int64(id) if key == "playlist_entry_id" => Some(MpvPlayerSessionID(id)),
                _ => None,
            })
            .ok_or(Error::Command)
    }

    pub fn pause(&self) -> Result<()> {
        self.mpv.set_property("pause", true)
    }

    pub fn resume(&self) -> Result<()> {
        self.mpv.set_property("pause", false)
    }

    pub fn is_paused(&self) -> Result<bool> {
        self.mpv.get_property("pause")
    }

    pub fn stop(&self) -> Result<()> {
        self.mpv.command(&["stop"])
    }

    pub fn seek(&self, position: Duration) -> Result<()> {
        self.mpv.command(&[
            "seek",
            &position.as_secs_f64().to_string(),
            "absolute+exact",
        ])
    }

    /// 与 core 的音量范围保持一致，只有进入 mpv 时才换算为百分比。
    pub fn set_volume(&self, volume: f32) -> Result<()> {
        if !volume.is_finite() {
            return Err(Error::InvalidParameter);
        }
        self.mpv
            .set_property("volume", f64::from(volume.clamp(0.0, 1.0)) * 100.0)
    }

    pub fn volume(&self) -> Result<f32> {
        Ok((self.mpv.get_property::<f64>("volume")? / 100.0) as f32)
    }

    pub fn set_speed(&self, speed: f64) -> Result<()> {
        if !speed.is_finite() || speed <= 0.0 {
            return Err(Error::InvalidParameter);
        }
        self.mpv.set_property("speed", speed)
    }

    pub fn speed(&self) -> Result<f64> {
        self.mpv.get_property("speed")
    }

    pub fn position(&self) -> Result<Option<Duration>> {
        self.read_time("time-pos")
    }

    /// 当前播放位置之后的解封装缓存时长。无缓存的本地文件可能没有此属性。
    /// 此处保留相对时长，由调用方按媒体时间计算 buffered 的结束位置。
    pub fn cache_duration(&self) -> Result<Option<Duration>> {
        self.read_time("demuxer-cache-duration")
    }

    pub fn duration(&self) -> Result<Option<Duration>> {
        self.read_time("duration")
    }

    fn read_time(&self, name: &str) -> Result<Option<Duration>> {
        // 加载中、空闲或直播流没有时长时，属性不可用与真实的 0 秒含义不同
        match self.mpv.get_property::<f64>(name) {
            Ok(seconds) => Duration::try_from_secs_f64(seconds)
                .map(Some)
                .map_err(|_| Error::PropertyError),
            Err(Error::PropertyUnavailable) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// 需要异步消费时也可以等待相同的事件流，回调模式无需调用此方法。
    pub async fn next_event(&mut self) -> MpvPlayerEvent {
        self.events.poll_next().await
    }
}
impl Drop for MpvPlayer {
    fn drop(&mut self) {
        self.pcm.clear(&self.mpv);
        self.events.shutdown(&self.mpv);
    }
}
