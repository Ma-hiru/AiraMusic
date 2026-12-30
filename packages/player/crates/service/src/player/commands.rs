use super::{AudioEvent as E, AudioStatus as S, engine::Engine, *};
use anyhow::ensure;
use std::{path::Path, time::Duration};

impl Engine {
    pub fn command(&mut self, cmd: AudioCommand) -> Result<AudioResult> {
        use AudioCommand::*;
        match cmd {
            GetState => (),
            GetOutputDevices => {
                let devices = mpv::MpvPlayerOutput::output_devices()?
                    .into_iter()
                    .map(|d| OutputDevice {
                        id: d.id,
                        name: d.name,
                        is_default: d.is_default,
                    })
                    .collect();
                return Ok(AudioResult::Devices(devices));
            }
            Load {
                load_id,
                uri,
                autoplay,
                start_time,
            } => {
                ensure!(!load_id.trim().is_empty(), "loadId 不能为空");
                ensure!(
                    self.state.load_id.as_ref() != Some(&load_id),
                    "请为新音源分配独立的 loadId"
                );
                ensure!(
                    !uri.contains(['\0', '\r', '\n'])
                        && (Path::new(&uri).is_absolute()
                            || ["https://", "http://", "file://"].iter().any(|scheme| uri
                                .strip_prefix(scheme)
                                .is_some_and(|s| !s.is_empty()))),
                    "仅支持本地绝对路径、file:// 和 HTTP(S) 音源"
                );
                Duration::try_from_secs_f64(start_time)?;
                self.uri = Some(uri);
                self.state.load_id = Some(load_id);
                self.state.duration = 0.;
                self.open(autoplay, start_time)?;
            }
            Play => {
                if self.entry.is_none() {
                    ensure!(self.uri.is_some(), "还没有加载音源");
                    // EOF 后原 mpv 条目已销毁。保留同一个逻辑 loadId，重新打开 URI，
                    // 兼容 core.ts 的 currentTime = 0 后 play() 和直接 play()。
                    self.open(true, self.pending_seek.unwrap_or(0.))?;
                } else {
                    if self.loaded {
                        self.mpv.resume()?;
                    }
                    self.desired_play = true;
                }
            }
            Pause => {
                self.mpv.pause()?;
                self.desired_play = false;
            }
            Stop => {
                self.mpv.stop()?;
                self.reset_entry();
                self.uri = None;
                self.desired_play = false;
                self.state.load_id = None;
                self.state.paused = true;
                self.state.status = S::Idle;
                self.state.current_time = 0.;
                self.state.duration = 0.;
                self.state.buffered = 0.;
                self.publish(&[E::Emptied]);
            }
            Seek { seconds } => {
                ensure!(self.uri.is_some(), "还没有加载音源");
                ensure!(seconds.is_finite(), "无效的时间");
                let seconds = self.clamp_time(seconds);
                let pos = Duration::try_from_secs_f64(seconds)?;
                if self.loaded {
                    self.mpv.seek(pos)?;
                    self.state.seeking = true;
                    if let Some(tap) = &mut self.tap {
                        tap.reset()
                    }
                    self.publish(&[E::Seeking]);
                } else {
                    self.pending_seek = Some(seconds);
                    self.state.current_time = seconds;
                    self.publish(&[E::TimeUpdate]);
                }
            }
            SetVolume { volume } => {
                ensure!(volume.is_finite(), "无效音量");
                let volume = volume.clamp(0., 1.);
                self.mpv.set_volume(volume)?;
                self.state.volume = volume;
                if volume > 0. {
                    self.state.muted = false;
                }
                self.publish(&[E::VolumeChange]);
            }
            SetMuted { muted } => {
                self.mpv
                    .set_volume(if muted { 0. } else { self.state.volume })?;
                self.state.muted = muted;
                self.publish(&[E::VolumeChange]);
            }
            SetSpeed { speed } => {
                self.mpv.set_speed(speed)?;
                self.state.speed = self.mpv.speed()?;
                self.publish(&[E::RateChange]);
            }
            SetOutput { output } => {
                self.mpv.set_output(output.clone().into())?;
                self.state.output = output;
                self.publish(&[E::OutputChange]);
            }
        }
        Ok(AudioResult::State(self.state.clone()))
    }

    pub fn clamp_time(&self, t: f64) -> f64 {
        if self.state.duration > 0. {
            t.clamp(0., self.state.duration)
        } else {
            t.max(0.)
        }
    }

    fn open(&mut self, autoplay: bool, start: f64) -> Result<()> {
        self.reset_entry();
        self.state.buffered = 0.;
        self.state.current_time = start;
        self.pending_seek = (start > 0.).then_some(start);
        self.desired_play = autoplay;
        self.state.paused = true;
        self.state.status = S::Loading;
        // 始终先暂停加载，Loaded 后再应用最新的 seek/play 意图，避免从头发出短暂声音。
        let result = self
            .mpv
            .pause()
            .and_then(|_| self.mpv.load(self.uri.as_deref().unwrap()));
        match result {
            Ok(entry) => {
                self.entry = Some(entry);
                self.publish(&[E::LoadStart]);
                Ok(())
            }
            Err(e) => {
                self.fail(e.to_string());
                Err(e.into())
            }
        }
    }
}
