//! 示例用的短 WAV。TempPath 必须活到播放器打开文件之后，函数返回时自动清理。
use std::{fs, time::Duration};

pub const TIMEOUT: Duration = Duration::from_secs(8);

/// 1 秒、16 kHz、双声道。真实设备使用全零样本，PCM 示例传入已知电平供校验。
pub fn wav(left: i16, right: i16) -> anyhow::Result<tempfile::TempPath> {
    let path = tempfile::Builder::new()
        .suffix(".wav")
        .tempfile()?
        .into_temp_path();
    let rate = 16_000u32;
    let bytes = rate * 4;
    let mut data = b"RIFF".to_vec();
    data.extend((bytes + 36).to_le_bytes());
    data.extend(b"WAVEfmt ");
    data.extend(16u32.to_le_bytes());
    data.extend(1u16.to_le_bytes()); // PCM
    data.extend(2u16.to_le_bytes());
    data.extend(rate.to_le_bytes());
    data.extend(bytes.to_le_bytes());
    data.extend(4u16.to_le_bytes());
    data.extend(16u16.to_le_bytes());
    data.extend(b"data");
    data.extend(bytes.to_le_bytes());
    for _ in 0..rate {
        data.extend(left.to_le_bytes());
        data.extend(right.to_le_bytes());
    }
    fs::write(&path, data)?;
    Ok(path)
}
