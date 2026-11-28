use crate::source::SourceAudioFormatHint;
use std::{path::PathBuf, time::Duration};

/// 控制命令通过队列异步执行，因此输入持有文件路径、URL 和请求头的所有权。
/// HTTP Client 由引擎复用，同一个会话的 Range 请求继续使用初次打开时的请求配置。
pub enum AudioInput {
    Local {
        path: PathBuf,
        format_hint: Option<SourceAudioFormatHint>,
    },
    Http {
        url: String,
        headers: Vec<(String, String)>,
        format_hint: Option<SourceAudioFormatHint>,
    },
}

pub enum AudioCommand {
    /// 替换当前音源并异步探测。就绪后等待播放命令。
    Load {
        input: AudioInput,
    },
    /// 播放已加载的音源；加载过程中可提前请求播放。自然结束后再次播放会从头打开音源。
    Play,
    Pause,
    Resume,
    /// 立即释放设备并取消音源读取，回到 Idle。音量和设备偏好继续用于下次加载。
    Stop,
    /// 请求跳转到音轨内的位置。通过状态变化观察定位结果。
    Seek {
        position: Duration,
    },
    SetVolume {
        volume: f32,
    },
    /// None 选择系统默认输出设备。指定设备时使用 playback::output_devices 返回的 ID。
    SetOutputDevice {
        device_id: Option<String>,
    },
}
