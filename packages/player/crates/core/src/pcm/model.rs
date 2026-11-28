use std::time::Duration;
use symphonia::core::audio::{ChannelLabel, Channels};

/// PCM 流的规格信息
/// 包含采样率和声道布局
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PcmSpec {
    pub sample_rate: u32,
    pub channel_layout: PcmChannelLayout,
}

/// 拥有所有权的交错式 f32 PCM
/// 每个音频帧包含每个声道的一个采样
#[derive(Debug)]
pub struct PcmBlock {
    /// 规格信息（包含采样率和声道布局）
    pub spec: PcmSpec,
    pub frames: usize,
    /// 首帧相对于音轨起点的时间
    pub timestamp: Option<Duration>,
    /// 交错式PCM数据
    pub samples: Vec<f32>,
}

/// 每个声道的语义和排列方式
/// - Channel Count 有多少个声道？2 / 6 / 8 ...
/// - Channel Layout 每个声道代表什么？ Stereo / 5.1 / Discrete / Ambisonic
/// - Storage Layout PCM 数据怎么排列？ Planar / Interleaved
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PcmChannelLayout {
    /// 具有明确扬声器位置的声道 掩码描述扬声器位置
    /// 扬声器按位序升序排列 前18位对应 WAVEFORMATEXTENSIBLE 定义的扬声器位置
    /// 掩码本身确实只有“哪些位置被占用”，没有显式的“第几个样本属于哪个位置”
    /// 对应关系来自 WAVEFORMATEXTENSIBLE 的约定：帧内声道顺序 = 掩码中置位的 bit 从低到高排列
    /// 所以第 i 个声道就是第 i 个被置位的 bit
    Positioned(u64),
    /// 只有数量，没有位置定义，Discrete(2) 不等于 Stereo
    Discrete(usize),
    /// 全景空间音频 按 ACN 顺序排列的 Ambisonic 声道，阶数为给定值
    /// 不是传统意义上的扬声器声道，而是一种描述三维声音场的编码方式
    /// 通过多个空间分量描述声音从不同方向传播的情况
    Ambisonic(u8),
    /// 声道按各自显式顺序排列
    /// 已知扬声器位置的声道附带对应的位置位
    Custom(Box<[Option<u64>]>), // 拥有所有权的堆上切片，适合表示创建后长度固定的声道描述列表
}
impl PcmChannelLayout {
    pub fn channel_count(&self) -> usize {
        match self {
            Self::Positioned(mask) => mask.count_ones() as usize,
            Self::Discrete(count) => *count,
            Self::Ambisonic(order) => (usize::from(*order) + 1).pow(2),
            Self::Custom(positions) => positions.len(),
        }
    }
}
impl From<&Channels> for PcmChannelLayout {
    fn from(channels: &Channels) -> Self {
        match channels {
            Channels::Positioned(positions) => PcmChannelLayout::Positioned(positions.bits()),
            Channels::Ambisonic(order) => PcmChannelLayout::Ambisonic(*order),
            Channels::Custom(labels) => PcmChannelLayout::Custom(
                labels
                    .iter()
                    .map(|label| match label {
                        ChannelLabel::Positioned(position) => Some(position.bits()),
                        _ => None,
                    })
                    .collect(),
            ),
            channels => PcmChannelLayout::Discrete(channels.count()),
        }
    }
}
