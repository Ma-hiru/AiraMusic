use crate::decoder::model::DecoderAudio;
use crate::{
    error::DecodeError,
    pcm::{PcmBlock, PcmChannelLayout, PcmSpec},
    source::{SourceAudioReader, SourceReadProgress, SourceReadSnapshot},
};
use anyhow::Result;
use std::sync::Arc;
use std::time::Duration;
use std::{collections::HashMap, mem};
use symphonia::core::meta::{StandardTag, Tag};
use symphonia::core::{
    codecs::audio::{AudioDecoder, well_known::CODEC_ID_MP3},
    errors::{Error as SymphoniaError, SeekErrorKind},
    formats::{FormatReader, SeekMode, SeekTo, TrackType, probe::Hint, well_known::FORMAT_ID_MP3},
    io::MediaSourceStream,
    packet::Packet,
    units::{Time, TimeBase, Timestamp},
};

const NANOS_PER_SECOND: i128 = 1_000_000_000;
// 预留三个 MPEG-1 Layer III 帧，用于在重置后恢复重叠与合成状态。
const MP3_SEEK_PREROLL_FRAMES: i128 = 3 * 1152;

/// 增量式音频解码。打开、读取和定位都应在阻塞线程上进行。
pub struct SymphoniaDecoder {
    symphonia_format_reader: Box<dyn FormatReader>,
    track: DecoderTrack,
    seekable: bool,
    tags: TagSnapshot,
    /// 音源下载进度；本地文件为整段可用
    source_progress: Option<Arc<SourceReadProgress>>,
    // 临时信息
    seek_target: Option<Duration>,
    ended: bool,
}
impl SymphoniaDecoder {
    /// 音源已下载的字节进度；无法判断时为 None
    pub fn source_progress(&self) -> Option<SourceReadSnapshot> {
        self.source_progress
            .as_ref()
            .map(|progress| progress.snapshot())
    }

    /// 进度句柄；解码器被移入阻塞任务时仍可直接读取
    pub fn progress_handle(&self) -> Option<Arc<SourceReadProgress>> {
        self.source_progress.clone()
    }
}
impl DecoderAudio for SymphoniaDecoder {
    fn open(source: SourceAudioReader) -> Result<Self> {
        let mut hint = Hint::new();
        let seekable = source.media_source.is_seekable();
        let source_progress = source.progress.clone();
        let stream = MediaSourceStream::new(source.media_source, Default::default());

        if let Some(ext) = &source.format_hint.extension {
            hint.with_extension(ext);
        }
        if let Some(mime) = &source.format_hint.mime {
            hint.with_extension(mime);
        }

        let format = symphonia::default::get_probe()
            .probe(&hint, stream, Default::default(), Default::default())
            .map_err(DecodeError::Probe)?;

        let track = DecoderTrack::open(format.as_ref())?;

        Ok(Self {
            symphonia_format_reader: format,
            track,
            seekable,
            seek_target: None,
            ended: false,
            tags: TagSnapshot::new(),
            source_progress,
        })
    }

    /// 返回当前音轨的时长；媒体未提供时长时返回 `None`；单位 nano
    fn duration(&self) -> Option<Duration> {
        // duration = track.time_base * track.duration
        self.track.duration
    }

    fn is_seekable(&self) -> bool {
        self.seekable && self.track.time_base.is_some()
    }

    /// 相对于音轨起点定位（考虑 Preroll）
    /// 下一个 PCM 块从 `position` 处或之后开始
    /// 定位到已知的音轨结尾会产生 EOF
    fn seek(&mut self, position: Duration) -> Result<()> {
        // 时间 -> tick(timestamp)

        let time_base = self
            .track
            .time_base
            .filter(|_| self.seekable)
            .ok_or(DecodeError::SeekUnsupported)?;

        if let Some(duration) = self.track.duration {
            if position > duration {
                return Err(DecodeError::SeekOutOfRange.into());
            }
            if position == duration {
                self.seek_target = None;
                self.ended = true;
                return Ok(());
            }
        }

        let seek_timestamp = self
            .track
            .seek_timestamp(position, time_base)
            .ok_or(DecodeError::SeekOutOfRange)?;

        self.symphonia_format_reader
            .seek(
                // Accurate	保证定位到目标时间之前或恰好目标位置
                // Coarse	允许定位到目标时间之后
                SeekMode::Accurate,
                SeekTo::Timestamp {
                    ts: seek_timestamp,
                    track_id: self.track.id,
                },
            )
            .map_err(|error| match error {
                SymphoniaError::SeekError(SeekErrorKind::OutOfRange) => DecodeError::SeekOutOfRange,
                SymphoniaError::SeekError(
                    SeekErrorKind::Unseekable | SeekErrorKind::ForwardOnly,
                ) => DecodeError::SeekUnsupported,
                error => DecodeError::Seek(error),
            })?;

        self.track.codec.reset();
        self.seek_target = Some(position);
        self.ended = false;

        Ok(())
    }

    /// 解码下一个音频块
    /// 音轨结束时返回 `None`
    fn next_pcm(&mut self) -> Result<Option<PcmBlock>> {
        if self.ended {
            return Ok(None);
        }

        let mut packet_error = None;
        loop {
            let packet = match self.symphonia_format_reader.next_packet() {
                Ok(Some(packet)) => packet,
                Ok(None) => {
                    self.ended = true;
                    return match packet_error {
                        Some(error) => Err(DecodeError::DecodePacket(error).into()),
                        None => Ok(None),
                    };
                }
                Err(SymphoniaError::ResetRequired) => {
                    self.track = DecoderTrack::open(self.symphonia_format_reader.as_ref())?;
                    self.seek_target = None;
                    packet_error = None;
                    continue;
                }
                Err(error) => return Err(DecodeError::ReadPacket(error).into()),
            };

            // 不是特定音轨的数据跳过
            if packet.track_id != self.track.id {
                continue;
            }

            // 因为某些容器允许在媒体流的不同位置携带元数据
            // FormatReader 在读取过程中，可能不断发现新的 Metadata
            // 新版本不一定包含所有旧信息，它可能只包含发生变化的字段。
            // 例如 Revision 1 只更新了 Title，那么 Artist 和 Album 仍然应该保留
            // Symphonia 官方将这种更新方式称为 Upsert
            let mut metadata = self.symphonia_format_reader.metadata();
            while let Some(revision) = metadata.pop() {
                upsert_tags(&mut self.tags, &revision.media.tags);
            }
            if let Some(revision) = metadata.current() {
                upsert_tags(&mut self.tags, &revision.media.tags);
            }

            let decoded = match self.track.codec.decode(&packet) {
                Ok(decoded) => {
                    packet_error = None;
                    decoded
                }
                Err(error @ (SymphoniaError::DecodeError(_) | SymphoniaError::IoError(_))) => {
                    tracing::debug!(track_id = self.track.id, %error, "skipping an undecodable audio packet");
                    packet_error = Some(error);
                    continue;
                }
                Err(error) => return Err(DecodeError::DecodePacket(error).into()),
            };
            if decoded.frames() == 0 {
                continue;
            }
            let sample_rate = decoded.spec().rate();
            let channel_layout: PcmChannelLayout = decoded.spec().channels().into();
            if sample_rate == 0 || channel_layout.channel_count() == 0 {
                return Err(DecodeError::InvalidPcmSpec.into());
            }

            // 计算package的相对start_ts的时间（分数表示，且单位为nano，考虑trim_st）
            let packet_time = self
                .track
                .time_base
                .map(|base| PacketTime::new(base, self.track.start_ts, &packet));
            let skip = packet_time
                .zip(self.seek_target)
                .map_or(0, |(time, target)| time.frames_before(target, sample_rate));
            if skip >= decoded.frames() {
                continue;
            }
            let frames = decoded.frames() - skip;

            let mut samples = Vec::new();
            decoded.slice(skip..).copy_to_vec_interleaved(&mut samples);
            let timestamp = packet_time.and_then(|time| time.after_frames(skip, sample_rate));

            self.seek_target = None;

            return Ok(Some(PcmBlock {
                spec: PcmSpec {
                    sample_rate,
                    channel_layout,
                },
                frames,
                timestamp,
                samples,
            }));
        }
    }
}

struct DecoderTrack {
    id: u32,
    time_base: Option<TimeBase>,
    start_ts: Timestamp,
    initial_packet_ts: Timestamp,
    duration: Option<Duration>,
    seek_preroll: Duration,
    codec: Box<dyn AudioDecoder>,
}
impl DecoderTrack {
    fn open(format: &dyn FormatReader) -> Result<Self> {
        // 打开默认音轨
        let track = format
            .default_track(TrackType::Audio)
            .ok_or(DecodeError::NoAudioTrack)?;

        // 编解码参数
        let codec_params = track
            .codec_params
            .as_ref()
            .and_then(|params| params.audio())
            .ok_or(DecodeError::MissingAudioCodecParameters(track.id))?;

        // 编解码器
        let codec = symphonia::default::get_codecs()
            .make_audio_decoder(codec_params, &Default::default())
            .map_err(DecodeError::OpenCodec)?;

        // 采样率
        let sample_rate = codec_params.sample_rate.filter(|rate| *rate != 0);

        // 时长
        let duration = track
            .time_base // tick
            .zip(track.duration)
            .and_then(|(base, duration)| base.calc_duration(duration))
            .and_then(|time| duration_from_nanos(time.as_nanos()))
            .or_else(|| {
                // 得不到就从采样率和帧换算
                let rate = sample_rate?;
                duration_from_nanos(
                    i128::from(track.num_frames?) * NANOS_PER_SECOND / i128::from(rate),
                )
            });

        // Seek 时需要提前解码多少时间（Seek Preroll）
        // 一些 MP3 解码器在 Seek 时，会向前寻找若干帧，先恢复 Bit Reservoir 和滤波器状态，再开始输出目标位置的音频
        let seek_preroll = sample_rate
            .filter(|_| codec_params.codec == CODEC_ID_MP3)
            .and_then(|rate| {
                // 将帧数转换成时间
                duration_from_nanos(MP3_SEEK_PREROLL_FRAMES * NANOS_PER_SECOND / i128::from(rate))
            })
            .unwrap_or_default();

        // 编码器可能在真正的音乐内容之前，产生一段用于编码器预热的音频数据, 通常称为：Encoder Delay（编码延迟）
        let initial_packet_ts = if format.format_info().format == FORMAT_ID_MP3 {
            track
                .start_ts
                .saturating_sub(track.delay.unwrap_or_default().into())
        } else {
            track.start_ts
        };

        Ok(Self {
            id: track.id,
            time_base: track.time_base,
            start_ts: track.start_ts,
            initial_packet_ts,
            duration,
            seek_preroll,
            codec,
        })
    }

    /// timestamp = position - preroll + start_timestamp or initial_packet_timestamp
    fn seek_timestamp(&self, position: Duration, time_base: TimeBase) -> Option<Timestamp> {
        let position = position.saturating_sub(self.seek_preroll);
        if position.is_zero() {
            // initial_packet_ts 到 start_ts 之间是 Encoder Delay 区域
            // 不能把其中任意位置当作独立的解码起点，需要从最早的 Packet 开始解码
            // 因为歌曲开头没有更早的数据可以用于 Preroll
            return Some(self.initial_packet_ts);
        }

        let time = Time::try_from_nanos_u128(position.as_nanos())?;
        let offset = time_base.calc_timestamp(time)?;

        // 正常时间同样需要建立 Decoder 的内部状态
        // 只不过不需要从整首歌曲的开头建立
        // 而是通过 Seek Preroll 在目标位置附近重新建立
        self.start_ts
            .get()
            .checked_add(offset.get())
            .map(Timestamp::new)
    }
}

/// 以纳秒表示的 Packet 时间 (相对时间)
/// 在帧裁剪完成前保留时基分母，以免损失精度
#[derive(Clone, Copy)]
struct PacketTime {
    nanos: i128,
    denom: i128,
}
impl PacketTime {
    fn new(base: TimeBase, track_start_ts: Timestamp, packet: &Packet) -> Self {
        // 无缝解码器会在返回 PCM 缓冲区之前去掉 trim_start（首部裁剪样本）
        // Ticks=PTS+TrimStart-Start
        let ticks = i128::from(packet.pts.get()) + i128::from(packet.trim_start.get())
            - i128::from(track_start_ts.get());
        // time = ticks * tick(秒)
        Self {
            nanos: ticks * i128::from(base.numer.get()) * NANOS_PER_SECOND,
            denom: i128::from(base.denom.get()),
        }
    }

    /// 计算的是当前 PCM Buffer 内部需要跳过多少个 Frame(>=0)，不负责寻找目标 Packet
    /// 不需要裁剪 ≠ 已经精确定位 这正是 Symphonia 的 SeekMode::Accurate 存在的原因
    fn frames_before(self, target: Duration, sample_rate: u32) -> usize {
        // T_packet = nanos / denom
        // T_target = target.as_nanos()
        // ΔT = T_target − T_packet = target − nanos / denom
        // remaining(放大了 denom 倍的纳秒,为了保留时间精度) = target × denom − nanos
        let remaining = (target.as_nanos() as i128 * self.denom - self.nanos).max(0) as u128;
        // Frames=Duration(s) * times SampleRate
        let frames = remaining
            .saturating_mul(u128::from(sample_rate))
            .div_ceil((self.denom * NANOS_PER_SECOND) as u128); // 向上取整(因为 PCM 的 Frame 是离散的，不存在半个 Frame)

        usize::try_from(frames).unwrap_or(usize::MAX)
    }

    /// 从 packet 起点往后走 skip 帧之后，对应的媒体时间是多少，也就是返回给播放器的时间戳
    fn after_frames(self, frames: usize, sample_rate: u32) -> Option<Duration> {
        let sample_rate = i128::from(sample_rate);

        // 拆成整数部分和小数部分（使用Euclidean Division（欧几里得除法），保证余数非负）：整数纳秒 + 正数的纳秒小数部分
        // 整纳秒部分
        let whole_nanos = self.nanos.div_euclid(self.denom);
        // 不足 1 纳秒的余数
        let fractional_nanos = self.nanos.rem_euclid(self.denom);

        // T = whole + fractional / denom
        // ΔT = (frames × 10⁹) / sample_rate
        // T_new = whole + fractional / denom + (frames × 10⁹) / sample_rate
        // T_new = whole + (fractional × sample_rate + frames × 10⁹ × denom) / (denom × sample_rate)
        let nanos = whole_nanos
            + (frames as i128 * NANOS_PER_SECOND * self.denom + fractional_nanos * sample_rate)
                / (self.denom * sample_rate);

        duration_from_nanos(nanos.max(0))
    }
}

#[derive(PartialEq, Eq, Hash)]
enum TagKey {
    Standard(mem::Discriminant<StandardTag>),
    Raw(String),
}
type TagSnapshot = HashMap<TagKey, Vec<Tag>>;

fn upsert_tags(snapshot: &mut TagSnapshot, tags: &[Tag]) {
    let mut updates = TagSnapshot::new();

    for tag in tags {
        let key = match &tag.std {
            Some(standard) => TagKey::Standard(mem::discriminant(standard)),
            None => TagKey::Raw(tag.raw.key.clone()),
        };
        updates.entry(key).or_default().push(tag.clone());
    }

    snapshot.extend(updates);
}

fn duration_from_nanos(nanos: i128) -> Option<Duration> {
    let seconds = u64::try_from(nanos / NANOS_PER_SECOND).ok()?;
    let subsec_nanos = u32::try_from(nanos % NANOS_PER_SECOND).ok()?;
    Some(Duration::new(seconds, subsec_nanos))
}
