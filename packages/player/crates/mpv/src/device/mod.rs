use cpal::traits::{DeviceTrait, HostTrait};
use rsmpv::{Error, Result};

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub enum MpvPlayerOutput {
    /// 跟随系统默认输出，设备选择交给 mpv
    #[default]
    System,
    /// 优先使用 output_devices 返回的完整 CPAL ID，也接受唯一的设备显示名
    Device(String),
    Null,
}
impl MpvPlayerOutput {
    pub fn output_devices() -> Result<Vec<MpvPlayerOutputDevice>, cpal::Error> {
        let host = cpal::default_host();
        let default = host.default_output_device().and_then(|d| d.id().ok());
        Ok(host
            .output_devices()?
            .filter_map(|device| {
                // 枚举期间拔出的设备可能已经拿不到 ID，跳过它，不影响其他设备。
                let id = device.id().ok()?;
                let name = device
                    .description()
                    .map(|d| d.name().to_owned())
                    .unwrap_or_else(|_| id.id().to_owned());
                Some(MpvPlayerOutputDevice {
                    is_default: default.as_ref() == Some(&id),
                    id: id.to_string(),
                    name,
                })
            })
            .collect())
    }

    pub(crate) fn resolve(&self) -> Result<String> {
        match self {
            Self::System => Ok("auto".into()),
            Self::Null => Ok("null".into()),
            Self::Device(key) => {
                let devices = Self::output_devices().map_err(|_| Error::AoInitFailed)?;
                Self::resolve_device(key, &devices)
            }
        }
    }

    fn resolve_device(key: &str, devices: &[MpvPlayerOutputDevice]) -> Result<String> {
        // 同名设备不能靠列表顺序选择。指定设备已消失时也不能悄悄从默认扬声器出声。
        let device = devices
            .iter()
            .find(|d| d.id == key)
            .or_else(|| {
                let mut matches = devices.iter().filter(|d| d.name == key);
                let first = matches.next()?;
                matches.next().is_none().then_some(first)
            })
            .ok_or(Error::InvalidParameter)?;

        // CPAL 使用 host:identifier，mpv 使用 driver/identifier。仅分割第一个冒号，
        // 保留 ALSA 的 hw:... 和 CoreAudio UID 内的分隔符。WASAPI 在枚举时裁掉端点前缀。
        let (host, id) = device.id.split_once(':').ok_or(Error::InvalidParameter)?;
        match host {
            "coreaudio" | "alsa" => Ok(format!("{host}/{id}")),
            "wasapi" => Ok(format!(
                "wasapi/{}",
                id.strip_prefix("{0.0.0.00000000}.").unwrap_or(id)
            )),
            _ => Err(Error::Unsupported),
        }
    }
}
impl TryFrom<MpvPlayerOutput> for String {
    type Error = Error;

    fn try_from(value: MpvPlayerOutput) -> std::result::Result<Self, Self::Error> {
        value.resolve()
    }
}

/// 只返回可保存的设备快照，避免把 CPAL 的运行时设备句柄交给调用方长期持有
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MpvPlayerOutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}
impl From<MpvPlayerOutputDevice> for MpvPlayerOutput {
    fn from(value: MpvPlayerOutputDevice) -> Self {
        Self::Device(value.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_native_ids_and_rejects_ambiguous_names() {
        let devices = [
            "coreaudio:USB:1",
            "wasapi:{0.0.0.00000000}.{test}",
            "alsa:hw:0,0",
        ]
        .map(|id| MpvPlayerOutputDevice {
            id: id.into(),
            name: "USB".into(),
            is_default: false,
        });
        assert_eq!(
            MpvPlayerOutput::resolve_device("USB", &devices),
            Err(Error::InvalidParameter)
        );
        assert_eq!(
            MpvPlayerOutput::resolve_device("USB", &devices[..1]).unwrap(),
            "coreaudio/USB:1"
        );
        assert_eq!(
            MpvPlayerOutput::resolve_device(&devices[1].id, &devices).unwrap(),
            "wasapi/{test}"
        );
        assert_eq!(
            MpvPlayerOutput::resolve_device(&devices[2].id, &devices).unwrap(),
            "alsa/hw:0,0"
        );
        assert_eq!(
            MpvPlayerOutput::resolve_device("missing", &devices),
            Err(Error::InvalidParameter)
        );
    }
}
