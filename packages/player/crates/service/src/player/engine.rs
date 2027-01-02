use super::{samples::Tap, *};
use crate::analyzer::MAX_FPS;
use mpv::{MpvPlayer, MpvPlayerEvent, MpvPlayerSessionID};
use std::time::Duration;

pub(super) struct Engine {
    pub mpv: MpvPlayer,
    pub state: AudioState,
    pub entry: Option<MpvPlayerSessionID>,
    pub uri: Option<String>,
    pub loaded: bool,
    pub desired_play: bool,
    pub pending_seek: Option<f64>,
    pub tap: Option<Tap>,
    events: broadcast::Sender<AudioChange>,
}

impl Engine {
    pub fn new(output: AudioOutput, events: broadcast::Sender<AudioChange>) -> Result<Self> {
        let mpv = MpvPlayer::with_output(output.clone().into())?;
        tracing::info!(target: "player::startup", "设置初始音量");
        mpv.set_volume(1.)?;
        Ok(Self {
            mpv,
            state: AudioState::new(output),
            entry: None,
            uri: None,
            loaded: false,
            desired_play: false,
            pending_seek: None,
            tap: None,
            events,
        })
    }

    pub fn publish(&mut self, events: &[AudioEvent]) {
        self.state.revision += 1;
        let _ = self.events.send(AudioChange {
            state: self.state.clone(),
            events: events.to_vec(),
        });
    }

    pub fn fail(&mut self, message: String) {
        self.reset_entry();
        let _ = self.mpv.stop();
        self.state.status = AudioStatus::Error;
        self.state.error = Some(message);
        self.state.paused = true;
        self.publish(&[AudioEvent::Error]);
    }

    pub fn reset_entry(&mut self) {
        self.entry = None;
        self.loaded = false;
        self.pending_seek = None;
        self.state.seeking = false;
        self.state.error = None;
        if let Some(tap) = &mut self.tap {
            tap.reset()
        }
    }

    pub async fn run(mut self, mut rx: mpsc::Receiver<Input>, stop: CancellationToken) {
        // 仅有实时订阅时轮询，周期要短于 120 FPS 的单帧间隔。
        let mut clock = tokio::time::interval(Duration::from_millis(1000 / u64::from(MAX_FPS)));
        clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = stop.cancelled() => break,
                input = rx.recv() => match input {
                    None => break,
                    Some(Input::Command(cmd, tx)) => {
                        let _ = tx.send(self.command(cmd));
                    }
                    Some(Input::Listen(tx)) => {
                        let _ = tx.send(self.subscribe_samples());
                    }
                },
                event = self.mpv.next_event() => {
                    if matches!(event, MpvPlayerEvent::Shutdown) {
                        self.fail("mpv 已关闭".into());
                        break;
                    }
                    if let Err(err) = self.handle_event(event) {
                        self.fail(err.to_string())
                    }
                },
                _ = clock.tick(), if self.tap.is_some() => self.flush_samples(),
            }
        }
        self.mpv.clear_pcm_callback();
        let _ = self.mpv.stop();
        drop(self.mpv);
        drop(rx);
    }
}
