/// 1 秒 48 kHz 单声道测试信号，所有测试只用 null 设备，既不访问网络媒体也不从扬声器出声。
pub fn sample() -> std::io::Result<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .prefix("测试 音频 ")
        .suffix(".wav")
        .tempfile()?
        .into_temp_path();
    let mut wav = b"RIFF".to_vec();
    wav.extend(96036u32.to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(48000u32.to_le_bytes());
    wav.extend(96000u32.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(96000u32.to_le_bytes());
    for n in 0..48000 {
        wav.extend(
            ((12000. * (n as f32 * std::f32::consts::TAU * 997. / 48000.).sin()) as i16)
                .to_le_bytes(),
        );
    }
    assert_eq!(wav.len(), 96044);
    std::fs::write(&file, wav)?;
    Ok(file)
}
