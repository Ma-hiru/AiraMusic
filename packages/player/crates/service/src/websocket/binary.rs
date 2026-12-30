use axum::body::Bytes;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// v1 全部使用 little-endian。0 为类型、1 为版本、2 为 f32 元素数、4 为序号、8 为秒数。
/// 频谱和波形的数据从 16 开始，PCM 另有采样率(u32)、声道数(u16)及预留位(u16)。
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BinaryFormat {
    pub version: u8,
    pub spectrum: u8,
    pub waveform: u8,
    pub pcm: u8,
    pub header_bytes: u8,
    pub pcm_header_bytes: u8,
}

pub const FORMAT: BinaryFormat = BinaryFormat {
    version: 1,
    spectrum: 1,
    waveform: 2,
    pcm: 3,
    header_bytes: 16,
    pcm_header_bytes: 24,
};

/// 解码后的二进制消息。time 为媒体时间（秒），sequence 在单次订阅内递增。
/// data 是以对应帧头大小为起点的 Float32Array 视图。频谱有峰值时按 [柱高, 峰值] 成对排列。
#[derive(TS)]
#[ts(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BinaryFrame<'a> {
    Spectrum {
        sequence: u32,
        time: f64,
        #[ts(type = "Float32Array")]
        data: &'a [f32],
    },
    Waveform {
        sequence: u32,
        time: f64,
        #[ts(type = "Float32Array")]
        data: &'a [f32],
    },
    Pcm {
        sequence: u32,
        time: f64,
        sample_rate: u32,
        channels: u16,
        #[ts(type = "Float32Array")]
        data: &'a [f32],
    },
}

impl BinaryFrame<'_> {
    pub(crate) fn encode(self) -> Bytes {
        let (kind, seq, time, data, pcm) = match self {
            Self::Spectrum {
                sequence,
                time,
                data,
            } => (FORMAT.spectrum, sequence, time, data, None),
            Self::Waveform {
                sequence,
                time,
                data,
            } => (FORMAT.waveform, sequence, time, data, None),
            Self::Pcm {
                sequence,
                time,
                sample_rate,
                channels,
                data,
            } => (
                FORMAT.pcm,
                sequence,
                time,
                data,
                Some((sample_rate, channels)),
            ),
        };
        let header = if kind == FORMAT.pcm {
            FORMAT.pcm_header_bytes
        } else {
            FORMAT.header_bytes
        };
        let mut bytes = Vec::with_capacity(header as usize + data.len() * 4);
        bytes.extend_from_slice(&[kind, FORMAT.version]);
        bytes.extend_from_slice(
            &u16::try_from(data.len())
                .expect("采样窗口超出协议上限")
                .to_le_bytes(),
        );
        bytes.extend_from_slice(&seq.to_le_bytes());
        bytes.extend_from_slice(&time.to_le_bytes());
        if let Some((rate, channels)) = pcm {
            bytes.extend_from_slice(&rate.to_le_bytes());
            bytes.extend_from_slice(&channels.to_le_bytes());
            bytes.extend_from_slice(&[0; 2]);
        }
        for value in data {
            bytes.extend_from_slice(&value.to_le_bytes())
        }
        bytes.into()
    }
}
