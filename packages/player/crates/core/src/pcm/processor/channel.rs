use crate::{error::PlaybackError, pcm::PcmChannelLayout};
use anyhow::Result;
use std::f32::consts::FRAC_1_SQRT_2;
use symphonia::core::audio::Position;

/// 根据输入的声道位置生成混音系数。CPAL 的通用配置提供声道数，
/// 因此在声道数相同且顺序兼容时直通，降混时以单声道或左右声道为目标。
/// 把多个输入声道按照一定权重混合成左右声道。这叫 Downmix（下混）
pub struct PcmChannelMixer {
    input_channels: usize,
    output_channels: usize,
    /// 保存每个输入声道应该如何分配到左右声道（混音规则表）
    /// 例如
    /// ```rust
    /// vec![
    ///     [1.0, 0.0], // FL
    ///     [0.0, 1.0], // FR
    ///     [0.707, 0.707], // FC
    ///     [0.0, 0.0], // LFE
    ///     [0.707, 0.0], // SL
    ///     [0.0, 0.707], // SR
    /// ];
    /// ```
    stereo_weights: Option<Vec<[f32; 2]>>,
}
impl PcmChannelMixer {
    pub fn new(layout: &PcmChannelLayout, output_channels: usize) -> Result<Self> {
        if matches!(layout, PcmChannelLayout::Ambisonic(_)) {
            // Ambisonic 的分量描述声场，需要独立解码才能映射到实际扬声器
            return Err(PlaybackError::UnsupportedChannelLayout(layout.clone()).into());
        }

        let input_channels = layout.channel_count();
        let left = Position::FRONT_LEFT.bits();
        let right = Position::FRONT_RIGHT.bits();
        // - 标准 FL、FR：不需要映射
        // - 非标准 Positioned：需要映射
        let map_stereo = input_channels == 2
            && output_channels == 2
            && match layout {
                // 如果包含已知扬声器位置，且顺序不是标准 FL、FR，需要映射
                PcmChannelLayout::Positioned(mask) => *mask != (left | right),
                PcmChannelLayout::Custom(positions) => {
                    positions.iter().any(Option::is_some)
                        && positions.as_ref() != [Some(left), Some(right)]
                }
                // Discrete：没有位置信息，默认按照原始顺序处理
                _ => false,
            };
        let stereo_weights = if input_channels == output_channels && !map_stereo {
            None
        } else {
            Some(Self::stereo_weights(layout, input_channels))
        };

        Ok(Self {
            input_channels,
            output_channels,
            stereo_weights,
        })
    }

    /// 将声道转换后的交错样本写入生产线程的复用缓冲。声道直通时借用输入切片。
    /// 实现了 Mono / Stereo 混音，不是任意多声道到任意多声道的完整映射
    pub fn mix<'a>(&self, samples: &'a [f32], output: &'a mut Vec<f32>) -> Result<&'a [f32]> {
        let Some(weights) = &self.stereo_weights else {
            // 如果没有权重矩阵，说明不需要声道转换
            return Ok(samples);
        };

        // 一一对应的帧数和样本数
        let frames = samples.len() / self.input_channels;
        let output_samples_len = frames
            .checked_mul(self.output_channels)
            .ok_or(PlaybackError::BufferSizeOverflow)?;

        output.clear();
        output.resize(output_samples_len, 0.0);
        for (input_frame, output_frame) in samples
            .chunks_exact(self.input_channels)
            .zip(output.chunks_exact_mut(self.output_channels))
        {
            // 初始化左右声道
            let (mut left, mut right) = (0.0, 0.0);
            // 遍历每个输入样本和对应的混音系数，计算左右声道的加权和（权重已经归一化了，放心加上）
            for (&sample, &[left_weight, right_weight]) in input_frame.iter().zip(weights) {
                let sample = if sample.is_finite() { sample } else { 0.0 };
                left += sample * left_weight;
                right += sample * right_weight;
            }
            // 如果目标是单声道，则把左右声道的加权和平均值写入单声道输出槽。
            if let [mono] = output_frame {
                *mono = (left + right) * 0.5;
            } else {
                // 没有目标扬声器掩码时，把左右声道送到前两个输出槽
                // 其余槽位保持静音，避免同一声道被重复送往多组输出
                output_frame[0] = left;
                output_frame[1] = right;
            }
        }

        Ok(output)
    }

    /// 生成混音矩阵
    fn stereo_weights(layout: &PcmChannelLayout, input_channels: usize) -> Vec<[f32; 2]> {
        // Mono 转 Stereo
        if input_channels == 1 {
            return vec![[1.0, 1.0]];
        }

        let mut weights: Vec<_> = match layout {
            // Positioned 的样本顺序与掩码的位序一致
            // 按照 bit 从低到高的顺序，找出所有存在的扬声器位置
            PcmChannelLayout::Positioned(mask) => (0..u64::BITS)
                .map(|bit| 1 << bit)
                .filter(|position| mask & position != 0)
                .map(|position| Self::speaker_mix(Some(position)))
                .collect(),
            // Custom 则使用它给出的顺序
            // 因为它已经明确提供了每个通道的位置，并且顺序就是输入样本的顺序
            PcmChannelLayout::Custom(positions) => positions
                .iter()
                .map(|&position| Self::speaker_mix(position))
                .collect(),
            // 独立声道没有扬声器位置。双声道保留顺序，其余布局把每个通道均衡分到左右。
            _ if input_channels == 2 => vec![[1.0, 0.0], [0.0, 1.0]],
            _ => vec![[0.5, 0.5]; input_channels],
        };

        let left_sum = weights.iter().map(|pair| pair[0]).sum::<f32>();
        let right_sum = weights.iter().map(|pair| pair[1]).sum::<f32>();
        // 预留 Headroom（峰值余量）归一化
        let headroom = left_sum.max(right_sum).max(1.0);
        for pair in &mut weights {
            pair[0] /= headroom;
            pair[1] /= headroom;
        }

        weights
    }

    /// 根据扬声器位置生成混音系数
    fn speaker_mix(position: Option<u64>) -> [f32; 2] {
        let position = position.and_then(Position::from_bits);
        match position {
            Some(Position::FRONT_LEFT) => [1.0, 0.0],
            Some(Position::FRONT_RIGHT) => [0.0, 1.0],
            // 中央声道同时进入左右声道，如果都保持 1.0，叠加时容易超过正常振幅范围
            Some(Position::FRONT_CENTER) => [FRAC_1_SQRT_2; 2],
            Some(Position::LFE1 | Position::LFE2) => [0.0; 2],
            Some(
                Position::REAR_LEFT
                | Position::SIDE_LEFT
                | Position::FRONT_LEFT_CENTER
                | Position::TOP_FRONT_LEFT
                | Position::TOP_REAR_LEFT
                | Position::TOP_SIDE_LEFT
                | Position::BOTTOM_FRONT_LEFT
                | Position::FRONT_LEFT_WIDE,
            ) => [FRAC_1_SQRT_2, 0.0],
            Some(
                Position::REAR_RIGHT
                | Position::SIDE_RIGHT
                | Position::FRONT_RIGHT_CENTER
                | Position::TOP_FRONT_RIGHT
                | Position::TOP_REAR_RIGHT
                | Position::TOP_SIDE_RIGHT
                | Position::BOTTOM_FRONT_RIGHT
                | Position::FRONT_RIGHT_WIDE,
            ) => [0.0, FRAC_1_SQRT_2],
            _ => [0.5; 2],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmix_keeps_channel_positions_and_does_not_fold_lfe_into_stereo() -> Result<()> {
        let mixer = PcmChannelMixer::new(&PcmChannelLayout::Positioned(0x3f), 2)?;
        let input = [
            0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0,
            0.0,
        ];
        let mut output = Vec::new();
        let mixed = mixer.mix(&input, &mut output)?;
        assert!(mixed[0] > 0.0 && mixed[1] == 0.0);
        assert!(mixed[2] > 0.0 && mixed[2] == mixed[3]);
        assert_eq!(&mixed[4..], &[0.0, 0.0]);

        let stereo = PcmChannelLayout::Custom(Box::new([
            Some(Position::FRONT_RIGHT.bits()),
            Some(Position::FRONT_LEFT.bits()),
        ]));
        let mixer = PcmChannelMixer::new(&stereo, 2)?;
        assert_eq!(mixer.mix(&[0.25, -0.5], &mut output)?, &[-0.5, 0.25]);
        let mono = PcmChannelMixer::new(&PcmChannelLayout::Discrete(1), 2)?;
        assert_eq!(
            mono.mix(&[0.25, -0.5], &mut output)?,
            &[0.25, 0.25, -0.5, -0.5]
        );
        Ok(())
    }
}
