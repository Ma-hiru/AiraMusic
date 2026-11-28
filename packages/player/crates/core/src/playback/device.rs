use crate::{error::PlaybackError, pcm::PcmSpec};
use anyhow::Result;
use cpal::{
    Device, DeviceId, SampleFormat, SupportedStreamConfig,
    traits::{DeviceTrait, HostTrait},
};
use std::cmp::Reverse;

/// 系统输出设备
/// ID 包含 CPAL 的后端和设备标识，可用于重新选择设备
/// Device 是一个运行时设备句柄，而 OutputDeviceInfo 是设备的描述信息
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutputDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// 枚举当前音频后端的输出设备快照
pub fn output_devices() -> Result<Vec<OutputDeviceInfo>> {
    // default_host() 并不代表默认输出设备，而是默认音频后端
    let host = cpal::default_host();

    // CPAL 提供了 DeviceId: Host + Device Identifier
    // id.to_string() 完整字符串
    // id.id() 设备标识符，不包含 Host
    // 不同后端可能暴露相同的设备名称，甚至代表不同的设备访问路径
    let default_id = host
        .default_output_device()
        .and_then(|device| device.id().ok());

    // Device 只是一个设备的句柄
    let devices = host
        .output_devices()
        .map_err(PlaybackError::ListOutputDevices)?;

    Ok(devices
        .filter_map(|device| {
            // 枚举期间被拔出的设备可能已经无法查询 ID，跳过该条目即可
            let id = device.id().ok()?;
            let name = device
                .description()
                .map(|description| description.name().to_owned())
                .unwrap_or_else(|_| id.id().to_owned());
            let is_default = default_id.as_ref() == Some(&id);

            Some(OutputDeviceInfo {
                id: id.to_string(),
                name,
                is_default,
            })
        })
        .collect())
}

/// 根据 ID 选择设备(没有指定时使用默认设备)
/// Device 句柄可能已经被释放，或者设备列表已经刷新
/// 所以需要根据 ID 重新找到设备
pub(crate) fn resolve_device(id: Option<&str>) -> Result<Device> {
    let Some(id) = id else {
        return Ok(cpal::default_host()
            .default_output_device()
            .ok_or(PlaybackError::NoOutputDevice)?);
    };

    let parse_error = |source| PlaybackError::InvalidOutputDeviceId {
        id: id.to_owned(),
        source,
    };
    let parsed: DeviceId = id.parse().map_err(parse_error)?;
    let host = cpal::host_from_id(parsed.host()).map_err(parse_error)?;

    Ok(host
        .device_by_id(&parsed)
        .ok_or_else(|| PlaybackError::OutputDeviceUnavailable(id.to_owned()))?)
}

/// 选择设备实际支持的配置，优先保留原始声道数和采样率
/// 解码出来的 PCM，和当前输出设备要求的 PCM，不一定一致
/// 如果设备无法直接接收源 PCM，返回可用的目标配置，由 Processor 补齐转换
pub(super) fn resolve_device_config(
    device: &Device,
    spec: &PcmSpec,
) -> Result<SupportedStreamConfig> {
    let sample_rate = spec.sample_rate;
    let channels = spec.channel_layout.channel_count();
    // 默认配置通常是系统或后端推荐的工作配置
    let default = device.default_output_config().ok().filter(|config| {
        // 声道数有效
        // 采样率有效
        // 设备输出格式是普通 PCM
        config.channels() > 0 && config.sample_rate() > 0 && is_normal_pcm(config.sample_format())
    });
    // 如果它已经满足我们的需求，就没必要再枚举所有配置
    if let Some(config) = &default
        && config.sample_rate() == sample_rate
        && usize::from(config.channels()) == channels
    {
        // 这里没有检查 SampleFormat 是否相同
        // 因为后续 Processor 可以进行数值格式转换
        return Ok(*config);
    }

    // 默认配置不符合，那就全部枚举检查
    // 一个 Range 不是一个配置，而是一系列可以选择的配置
    // 默认配置可用时也当作候选，以防止部分设备只能查询默认配置，这样仍可通过转换播放
    let ranges = match device.supported_output_configs() {
        Ok(ranges) => ranges,
        Err(error) => return default.ok_or_else(|| PlaybackError::QueryOutputConfig(error).into()),
    };

    let default_rate = default.as_ref().map(SupportedStreamConfig::sample_rate);
    let default_format = default.as_ref().map(SupportedStreamConfig::sample_format);
    let choices = ranges
        .filter(|config| {
            config.channels() > 0
                && config.min_sample_rate() > 0
                && is_normal_pcm(config.sample_format())
        })
        .filter_map(|range| {
            let supported = range.min_sample_rate()..=range.max_sample_rate();
            let rate = if supported.contains(&sample_rate) {
                // 能使用源采样率，就使用源采样率
                sample_rate
            } else if let Some(rate) = default_rate.filter(|rate| supported.contains(rate)) {
                // 否则，能使用设备默认采样率，就使用默认采样率
                rate
            } else {
                // 否则，选择距离源采样率最近的区间边界
                sample_rate.max(*supported.start()).min(*supported.end())
            };
            range.try_with_sample_rate(rate)
        });

    Ok(default
        .into_iter()
        .chain(choices)
        .min_by_key(|config| {
            let count = usize::from(config.channels());
            let channel_rank = match count {
                count if count == channels => 0,
                // 如果必须转换，就优先选择双声道，其次单声道，最后其他声道数
                2 => 1,
                1 => 2,
                _ => 3,
            };

            let rate = config.sample_rate();
            let format = config.sample_format();
            // 必须变换声道时优先走布局明确的双声道或单声道
            // 同等声道选择下优先匹配源采样率，避免不必要的重采样
            (
                channel_rank,
                rate != sample_rate,               // false < true
                Some(rate) != default_rate, // 两个候选都不能保持源采样率，那么优先选择设备默认采样率
                rate.abs_diff(sample_rate), // 前面的条件仍然相同，就选择和源采样率差距较小的配置
                Some(format) != default_format, // 优先默认 SampleFormat
                format != SampleFormat::F32, // 优先 F32（F32 是音频 DSP 中非常常见的内部处理格式）
                Reverse(format.bits_per_sample()), // 优先更高位深
            )
        })
        .ok_or(PlaybackError::UnsupportedOutputConfig {
            sample_rate,
            channels,
        })?)
}

// SampleFormat 不一定都是 PCM,CPAL 除了普通 PCM，还定义了 DSD 格式
fn is_normal_pcm(format: SampleFormat) -> bool {
    format.is_float() || format.is_int() || format.is_uint()
}
