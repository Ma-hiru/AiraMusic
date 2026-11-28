use super::PlaybackState;
use std::sync::Arc;

/// 普通事件有单调递增的序号。广播接收者落后时，可以读取最新快照并从该序号继续消费。
#[derive(Clone, Debug)]
pub struct AudioEvent {
    pub sequence: u64,
    pub session_id: Option<u64>,
    pub kind: AudioEventKind,
}

#[derive(Clone, Debug)]
pub enum AudioEventKind {
    /// Ended 在输出队列及设备尾音排空后发布。
    StateChanged(PlaybackState),
    OutputDeviceChanged {
        device_id: Option<String>,
    },
    /// 后台打开音源、定位、解码或输出失败。命令参数错误由 execute 直接返回。
    Error(Arc<anyhow::Error>),
}
