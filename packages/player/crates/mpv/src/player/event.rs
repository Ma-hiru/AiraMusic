use super::{EndFileReason, Error, Result};
use rsmpv::{Event, Format, Mpv, PropertyData};
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{Arc, Mutex, mpsc},
    thread::{self, JoinHandle},
    time::Duration,
};
use tokio::sync::broadcast::{Receiver, channel, error};

/// 每次 load 都会分配新的条目 ID，即使两次播放同一个 URL 也能区分
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MpvPlayerSessionID(pub i64);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MpvPlayerEvent {
    LoadStart(MpvPlayerSessionID),
    Loaded(MpvPlayerSessionID),
    Play(MpvPlayerSessionID),
    Pause(MpvPlayerSessionID),
    Waiting(MpvPlayerSessionID),
    Seeking(MpvPlayerSessionID),
    Seeked(MpvPlayerSessionID),
    /// 首次准备就绪、跳转或缓冲结束
    /// 暂停时也可能发生，不能当作 Play
    PlaybackRestart(MpvPlayerSessionID),
    TimeUpdate {
        id: MpvPlayerSessionID,
        position: Duration,
    },
    DurationChange {
        id: MpvPlayerSessionID,
        duration: Duration,
    },
    /// 仅自然播完触发
    /// 主动停止、换曲和打开失败分别走 Stopped、Error
    Ended(MpvPlayerSessionID),
    Stopped {
        id: MpvPlayerSessionID,
        reason: EndFileReason,
    },
    Error {
        id: MpvPlayerSessionID,
        error: Error,
    },
    QueueOverflow,
    Shutdown,
}

#[derive(Default)]
struct MpvPlayerEventInnerState {
    active: Option<MpvPlayerSessionID>,
    paused: Option<bool>,
    seeking: bool,
}
impl MpvPlayerEventInnerState {
    fn playback(&mut self, id: MpvPlayerSessionID, paused: bool, emit: &impl Fn(MpvPlayerEvent)) {
        if self.paused != Some(paused) {
            self.paused = Some(paused);
            emit(if paused {
                MpvPlayerEvent::Pause(id)
            } else {
                MpvPlayerEvent::Play(id)
            });
        }
    }

    fn update(&mut self, event: Event, mpv: &Mpv, emit: &impl Fn(MpvPlayerEvent)) {
        use MpvPlayerEvent as E;
        // 只有 StartFile 和 EndFile 带条目 ID。按队列顺序归属其他事件，
        // 即使下一首 load 已经返回，也不会把前一首尚未消费的结束事件算给新歌。
        match event {
            Event::StartFile { playlist_entry_id } => {
                let id = MpvPlayerSessionID(playlist_entry_id);
                *self = Self {
                    active: Some(id),
                    ..Self::default()
                };
                emit(E::LoadStart(id));
            }
            Event::EndFile {
                playlist_entry_id,
                reason,
                error,
                ..
            } => {
                let id = MpvPlayerSessionID(playlist_entry_id);
                if self.active == Some(id) {
                    *self = Self::default();
                }
                emit(match reason {
                    EndFileReason::Eof => E::Ended(id),
                    EndFileReason::Error => E::Error {
                        id,
                        error: error.unwrap_or(Error::Generic),
                    },
                    _ => E::Stopped { id, reason },
                });
            }
            Event::QueueOverflow => {
                *self = Self::default();
                emit(E::QueueOverflow);
            }
            Event::Shutdown => emit(E::Shutdown),
            other => {
                let Some(id) = self.active else { return };
                match other {
                    Event::FileLoaded => emit(E::Loaded(id)),
                    Event::Seek => {
                        self.seeking = true;
                        emit(E::Seeking(id));
                    }
                    Event::PlaybackRestart => {
                        if std::mem::take(&mut self.seeking) {
                            emit(E::Seeked(id));
                        }
                        // 初次观察 pause 会收到初始值，即使播放器仍然空闲。
                        // 等首帧准备好再取实际状态，以后靠属性变化推送，避免 seek 重复 Play。
                        if self.paused.is_none()
                            && let Ok(paused) = mpv.get_property("pause")
                        {
                            self.playback(id, paused, emit);
                        }
                        emit(E::PlaybackRestart(id));
                    }
                    Event::PropertyChange { userdata, data, .. } => match (userdata, data) {
                        (1, PropertyData::Flag(paused)) if self.paused.is_some() => {
                            self.playback(id, paused, emit)
                        }
                        (2, PropertyData::Double(t)) => {
                            if let Ok(position) = Duration::try_from_secs_f64(t) {
                                emit(E::TimeUpdate { id, position });
                            }
                        }
                        (3, PropertyData::Double(t)) => {
                            if let Ok(duration) = Duration::try_from_secs_f64(t) {
                                emit(E::DurationChange { id, duration });
                            }
                        }
                        (4, PropertyData::Flag(true)) => emit(E::Waiting(id)),
                        _ => {}
                    },
                    _ => {}
                }
            }
        }
    }
}

type MpvPlayerEventListener = Arc<dyn Fn(MpvPlayerEvent) + Send + Sync>;

pub(super) struct MpvPlayerEventRegistry {
    listener: Arc<Mutex<Option<MpvPlayerEventListener>>>,
    worker: Option<JoinHandle<()>>,
    receiver: Receiver<MpvPlayerEvent>,
}
impl MpvPlayerEventRegistry {
    pub fn start(mpv: Arc<Mpv>) -> Result<Self> {
        mpv.observe_property(1, "pause", Format::Flag)?;
        mpv.observe_property(2, "time-pos", Format::Double)?;
        mpv.observe_property(3, "duration", Format::Double)?;
        mpv.observe_property(4, "paused-for-cache", Format::Flag)?;

        // mpv 的回调可能在注册时同步执行，也可能来自任意内部线程。
        // 单槽只表示「有事可做」，事件本身仍在 mpv 队列里，不能在回调里重入 mpv
        let (signal, wakeup) = mpsc::sync_channel(1);
        let listener = Arc::new(Mutex::new(None::<MpvPlayerEventListener>));

        // 保留原有异步入口。无人消费时只保留最近的事件，不会反压工作线程。
        let (sender, receiver) = channel(128);
        let mpv_clone = mpv.clone();
        let listener_clone = listener.clone();
        let worker = thread::Builder::new()
            .name("mpv-events".into())
            .spawn(move || {
                let mut state = MpvPlayerEventInnerState::default();
                let emit = |event| {
                    let _ = sender.send(event);
                    // 释放锁再调用，允许回调内部切歌、暂停、清除或替换自身。
                    let callback = listener_clone.lock().unwrap().clone();
                    if let Some(callback) = callback {
                        let _ = catch_unwind(AssertUnwindSafe(|| callback(event)));
                    }
                };
                while wakeup.recv().is_ok() {
                    while let Some(event) = mpv_clone.poll_event() {
                        let shutdown = matches!(event, Event::Shutdown);
                        state.update(event, &mpv_clone, &emit);
                        if shutdown {
                            return;
                        }
                    }
                }
            })
            .map_err(|_| Error::Generic)?;

        mpv.set_wakeup_callback(move || {
            let _ = signal.try_send(());
        });

        Ok(Self {
            listener,
            worker: Some(worker),
            receiver,
        })
    }

    pub fn listen(&self, callback: Option<MpvPlayerEventListener>) {
        // 旧回调可能持有析构时会再次访问播放器的对象，放到锁外释放
        let previous = std::mem::replace(&mut *self.listener.lock().unwrap(), callback);
        drop(previous);
    }

    pub async fn poll_next(&mut self) -> MpvPlayerEvent {
        match self.receiver.recv().await {
            Ok(event) => event,
            Err(error::RecvError::Lagged(_)) => MpvPlayerEvent::QueueOverflow,
            Err(error::RecvError::Closed) => MpvPlayerEvent::Shutdown,
        }
    }

    pub fn shutdown(&mut self, mpv: &Mpv) {
        self.listen(None);
        // 注销会释放唯一的 signal，解除 recv 阻塞。回调内释放最后一个播放器
        // 引用时不能 join 自己，工作线程持有独立的 Arc<Mpv> 直到退出。
        mpv.clear_wakeup_callback();
        if let Some(worker) = self.worker.take()
            && worker.thread().id() != thread::current().id()
        {
            let _ = worker.join();
        }
    }
}
