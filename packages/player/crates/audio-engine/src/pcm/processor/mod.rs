mod channel;
mod resampler;

use super::model::{PcmBlock, PcmSpec};
use crate::error::PlaybackError;
use anyhow::Result;
use channel::*;
use resampler::*;

/// PCM 在生产线程先进行声道变换，再按目标采样率转换。中间缓冲在块之间复用。
pub struct PcmProcessor {
    /// 声道变换
    mixer: PcmChannelMixer,
    /// 采样率转换
    resampler: Option<PcmSampleRateConverter>,
    /// 声道变换的中间缓冲区
    mixed: Vec<f32>,
    /// 重采样后的输出缓冲区
    resampled: Vec<f32>,
}
impl PcmProcessor {
    pub fn new(source: &PcmSpec, sample_rate: u32, channels: usize) -> Result<Self> {
        Ok(Self {
            mixer: PcmChannelMixer::new(&source.channel_layout, channels)?,
            resampler: if source.sample_rate != sample_rate {
                Some(PcmSampleRateConverter::new(
                    source.sample_rate,
                    sample_rate,
                    channels, // Resampler 接收的 channels 是目标声道数，而不是源声道数,因为 Mixer 已经把声道转换了
                )?)
            } else {
                None
            },
            mixed: Vec::new(),
            resampled: Vec::new(),
        })
    }

    /// 输入切片已经按完整帧对齐。无需转换时返回原始切片，不做复制
    /// 调用一次 process，不代表一定产生了新的输出 PCM
    /// 因为重采样器可能还在等待足够的输入数据
    pub fn process<'a>(&'a mut self, input: &'a [f32]) -> Result<&'a [f32]> {
        let mixed = self.mixer.mix(input, &mut self.mixed)?;
        let Some(resampler) = &mut self.resampler else {
            return Ok(mixed);
        };
        self.resampled.clear();
        resampler.push(mixed, &mut self.resampled)?;
        Ok(&self.resampled)
    }

    /// PcmProcessor 并不自己实现 Flush，而是把任务委托给内部的 PcmSampleRateConverter
    /// Mixer 不存在需要冲刷的滤波器状态,是逐 Frame 计算的
    pub fn finish(&mut self) -> Result<&[f32]> {
        self.resampled.clear();
        if let Some(resampler) = &mut self.resampler {
            resampler.finish(&mut self.resampled)?;
        }
        Ok(&self.resampled)
    }

    /// Mixer、Resampler、Ring Buffer 都依赖一个前提: 输入 PCM 必须是完整 Frame 对齐的数据
    /// CPAL 和环形缓冲以完整帧处理数据，坏的帧数或采样率必须在写入前报错，
    /// 否则会破坏后续块的声道对齐
    pub fn validate_block(block: &PcmBlock) -> Result<()> {
        let channels = block.spec.channel_layout.channel_count();
        if block.spec.sample_rate == 0
            || channels == 0
            || block.frames.checked_mul(channels) != Some(block.samples.len())
        {
            return Err(PlaybackError::InvalidPcmBlock {
                frames: block.frames,
                channels,
                sample_rate: block.spec.sample_rate,
                samples: block.samples.len(),
            }
            .into());
        }
        // 并没有检查每个 Sample
        // 这是因为数据检查分散在后续处理阶段：
        // - Mixer：混音前检查非有限值。
        // - Resampler：进入滤波器之前检查非有限值。
        // - Ring Buffer Consumer：输出前检查非有限值。
        Ok(())
    }
}
