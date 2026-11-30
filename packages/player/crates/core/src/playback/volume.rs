use crate::error::PlaybackError;
use anyhow::Result;
use std::sync::atomic::{AtomicU32, Ordering};

/// 跨线程共享音量
///
/// 音量目标独立于 PCM 队列
/// 生产端修改目标，输出回调读取目标
/// 已缓冲的样本也会按新音量播放
pub(super) struct Volume(AtomicU32); // 音频回调线程有一个特殊要求：不能因为等待其他线程释放锁而阻塞
impl Volume {
    pub fn new(value: f32) -> Result<Self> {
        Ok(Self(AtomicU32::new(
            Self::validate_volume(value)?.to_bits(),
        )))
    }

    pub fn get(&self) -> f32 {
        // Relaxed：只保证当前原子变量的读写是原子的，不额外建立跨变量的同步关系。
        // Acquire / Release：可以用于建立线程之间的同步关系。
        // SeqCst：提供更强的全局顺序保证。
        f32::from_bits(self.0.load(Ordering::Relaxed)) // 我们只需要原子性，不需要额外的线程同步顺序
    }

    pub fn set(&self, value: f32) -> Result<()> {
        self.0
            .store(Self::validate_volume(value)?.to_bits(), Ordering::Relaxed);
        Ok(())
    }

    fn validate_volume(value: f32) -> Result<f32> {
        if !value.is_finite() {
            return Err(PlaybackError::InvalidVolume(value).into());
        }
        Ok(value.clamp(0.0, 1.0))
    }
}

/// 音量变化时，不要直接跳到目标值，而是在短时间内逐渐变化
/// 否则波形在某个位置突然产生了不连续的跳变，这种突变会产生宽频瞬态，听起来可能就是爆音
///
/// 约 5 ms 的线性过渡，用于降低直接跳变增益造成的爆音
/// 每帧只推进一次增益，保证同一帧的所有声道使用同一个值
pub(super) struct GainRamp {
    /// 当前实际使用的增益
    current: f32,
    /// 希望达到的目标增益
    target: f32,
    /// 每个 Frame 增加或减少多少增益
    step: f32,
    /// 距离渐变结束还剩多少 Frame
    remaining: u32,
    /// 一次完整渐变需要多少 Frame
    ramp_frames: u32,
}
impl GainRamp {
    pub fn new(value: f32, sample_rate: u32) -> Self {
        Self {
            current: value,
            target: value,
            step: 0.0,
            remaining: 0,
            ramp_frames: sample_rate.div_ceil(200), // frames = sample_rate * 0.005 = sample_rate / 200
        }
    }

    // 启动渐变
    pub fn set_target(&mut self, value: f32) {
        if self.target != value {
            self.target = value;
            self.remaining = self.ramp_frames;
            self.step = (value - self.current) / self.ramp_frames as f32;
        }
    }

    pub fn next(&mut self) -> f32 {
        if self.remaining != 0 {
            self.remaining -= 1;
            if self.remaining == 0 {
                self.current = self.target;
            } else {
                self.current += self.step;
            }
        }
        self.current
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_volume_target_does_not_restart_the_ramp() -> Result<()> {
        let volume = Volume::new(1.0)?;
        let mut ramp = GainRamp::new(volume.get(), 800);
        volume.set(0.0)?;
        for expected in [0.75, 0.5, 0.25, 0.0, 0.0] {
            ramp.set_target(volume.get());
            assert_eq!(ramp.next(), expected);
        }
        assert!(volume.set(f32::NAN).is_err());
        assert_eq!(volume.get(), 0.0);
        Ok(())
    }
}
