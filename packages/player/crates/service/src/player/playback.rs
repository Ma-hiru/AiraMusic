use super::{AudioEvent as E, AudioStatus as S, engine::Engine};
use anyhow::Result;
use mpv::MpvPlayerEvent as M;
use std::time::Duration;

impl Engine {
    fn progress(&mut self, time: f64) {
        self.state.current_time = self.clamp_time(time);
        let end = match self.mpv.cache_duration().ok().flatten() {
            Some(cache) => self.clamp_time(time + cache.as_secs_f64()),
            None if self.uri.as_ref().is_some_and(|s| !s.starts_with("http")) => {
                self.state.duration
            }
            None => self.state.current_time,
        };
        if (end - self.state.buffered).abs() > 0.05 {
            self.state.buffered = end;
            self.publish(&[E::TimeUpdate, E::Progress])
        } else {
            self.publish(&[E::TimeUpdate])
        }
    }

    pub fn handle_event(&mut self, event: M) -> Result<()> {
        // loadfile 返回的条目号与 TS 的 loadId 生命周期不同。快速换源以及 EOF 重播时，
        // 任何旧条目的 Ended、Stopped、Error 和进度都不能写入新状态。
        let id = match event {
            M::LoadStart(i)
            | M::Loaded(i)
            | M::Play(i)
            | M::Pause(i)
            | M::Waiting(i)
            | M::Seeking(i)
            | M::Seeked(i)
            | M::PlaybackRestart(i)
            | M::Ended(i)
            | M::TimeUpdate { id: i, .. }
            | M::DurationChange { id: i, .. }
            | M::Stopped { id: i, .. }
            | M::Error { id: i, .. } => i,
            M::QueueOverflow | M::Shutdown => anyhow::bail!("mpv 事件流中断"),
        };
        if self.entry != Some(id) {
            return Ok(());
        }
        match event {
            M::Loaded(_) => {
                self.loaded = true;
                if let Some(d) = self.mpv.duration()? {
                    self.state.duration = d.as_secs_f64()
                }
                if let Some(t) = self.pending_seek.take() {
                    let t = self.clamp_time(t);
                    self.mpv.seek(Duration::try_from_secs_f64(t)?)?;
                    self.state.current_time = t;
                }
                self.state.status = S::Paused;
                self.publish(&[
                    E::LoadedMetadata,
                    E::DurationChange,
                    E::LoadedData,
                    E::CanPlay,
                ]);
                if self.desired_play {
                    self.mpv.resume()?
                }
            }
            M::Play(_) if self.desired_play => {
                self.state.paused = false;
                self.state.status = S::Playing;
                self.publish(&[E::Play, E::Playing]);
            }
            M::Pause(_) if !self.desired_play => {
                self.state.paused = true;
                self.state.status = S::Paused;
                self.publish(&[E::Pause]);
            }
            M::Waiting(_) if self.desired_play => {
                self.state.status = S::Waiting;
                self.publish(&[E::Waiting]);
            }
            M::PlaybackRestart(_)
                if self.desired_play
                    && self.state.status != S::Playing
                    && !self.mpv.is_paused()? =>
            {
                self.state.paused = false;
                self.state.status = S::Playing;
                self.publish(&[E::Playing]);
            }
            M::Seeking(_) if !self.state.seeking => {
                self.state.seeking = true;
                self.publish(&[E::Seeking]);
            }
            M::Seeked(_) => {
                self.state.seeking = false;
                if let Some(t) = self.mpv.position()? {
                    self.state.current_time = t.as_secs_f64()
                }
                self.publish(&[E::Seeked, E::TimeUpdate]);
            }
            M::DurationChange { duration, .. } if self.state.duration != duration.as_secs_f64() => {
                self.state.duration = duration.as_secs_f64();
                self.publish(&[E::DurationChange]);
            }
            M::TimeUpdate { position, .. } if self.loaded && !self.state.seeking => {
                self.progress(position.as_secs_f64())
            }
            M::Ended(_) => {
                self.reset_entry();
                self.state.status = S::Ended;
                self.state.paused = true;
                if self.state.duration > 0. {
                    self.state.current_time = self.state.duration
                }
                self.publish(&[E::TimeUpdate, E::Ended]);
            }
            M::Error { error, .. } => self.fail(error.to_string()),
            M::Stopped { .. } => self.fail("音源意外停止".into()),
            _ => (),
        }
        Ok(())
    }
}
