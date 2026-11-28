use super::protocol::{ClientMessage, Command, Reply, VERSION};
use crate::{
    player::{Request, View},
    server::State,
};
use anyhow::{Result, ensure};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    sync::{Arc, atomic::Ordering::Relaxed},
    time::{Duration, Instant},
};
use tokio::{sync::oneshot, task::JoinSet, time::timeout};

pub async fn run(mut socket: WebSocket, state: Arc<State>) -> Result<()> {
    let first = timeout(Duration::from_secs(5), socket.recv()).await?;
    let Some(Ok(Message::Text(first))) = first else {
        anyhow::bail!("missing handshake");
    };
    let ClientMessage::Hello { token, version } = serde_json::from_str(&first)? else {
        anyhow::bail!("missing handshake");
    };
    ensure!(
        version == VERSION && token == state.token,
        "invalid handshake"
    );

    let mut view = state.view.clone();
    let mut spectrum = state.engine.subscribe_spectrum();
    let mut previous = view.borrow_and_update().clone();
    socket
        .send(message(
            json!({ "type": "snapshot", "version": VERSION, "state": previous }),
        )?)
        .await?;
    let (mut writer, mut reader) = socket.split();
    let mut tasks = JoinSet::<Reply>::new();
    let mut subscription = Subscription::new(state.clone());
    let mut last_frame = None::<Instant>;

    loop {
        let outgoing = tokio::select! {
            _ = state.shutdown.cancelled() => break,
            changed = view.changed() => {
                if changed.is_err() { break; }
                let current = view.borrow_and_update().clone();
                let patch = update(&previous, &current);
                previous = current;
                message(json!({ "type": "update", "state": patch }))?
            }
            changed = spectrum.changed(), if subscription.fps > 0 => {
                if changed.is_err() { break; }
                let frame = spectrum.borrow_and_update().clone();
                if let Some(frame) = frame {
                    let rate = Duration::from_secs_f32(1.0 / subscription.fps as f32);
                    if last_frame.is_some_and(|instant| instant.elapsed() + Duration::from_millis(2) < rate) {
                        continue;
                    }
                    last_frame = Some(Instant::now());
                    message(json!({
                        "type": "spectrum",
                        "frame": { "sessionId": frame.session_id, "sampleRate": frame.sample_rate, "bands": frame.bands }
                    }))?
                } else {
                    last_frame = None;
                    message(json!({ "type": "spectrum", "frame": null }))?
                }
            }
            result = tasks.join_next(), if !tasks.is_empty() => {
                let Some(Ok(reply)) = result else { continue; };
                // 同一客户端收到命令确认时，读同步属性应当能看到该命令已提交的状态。
                if view.has_changed().unwrap_or(false) {
                    let current = view.borrow_and_update().clone();
                    let patch = update(&previous, &current);
                    previous = current;
                    let patch = message(json!({ "type": "update", "state": patch }))?;
                    timeout(Duration::from_secs(5), writer.send(patch)).await??;
                }
                message(reply)?
            }
            input = reader.next() => {
                let Some(input) = input else { break; };
                match input? {
                    Message::Close(_) => break,
                    Message::Text(text) => {
                        let Ok(ClientMessage::Command { request_id, command }) = serde_json::from_str(&text) else {
                            if let Some(id) = serde_json::from_str::<Value>(&text).ok()
                                .and_then(|value| value["requestId"].as_str().map(str::to_owned))
                            {
                                writer.send(message(reply(id, Err(anyhow::anyhow!("无效的播放器命令"))))?).await?;
                            }
                            continue;
                        };
                        if tasks.len() >= 32 {
                            writer.send(message(reply(request_id, Err(anyhow::anyhow!("播放器请求过多"))))?).await?;
                            continue;
                        }
                        match command {
                            Command::Spectrum { fps } => {
                                subscription.set_fps(fps);
                                last_frame = None;
                                writer.send(message(reply(request_id, Ok(Value::Null)))?).await?;
                            }
                            Command::Palette { url, max_dimension } => {
                                let covers = state.covers.clone();
                                tasks.spawn(async move {
                                    let result = covers.get(&url, max_dimension).await
                                        .and_then(|colors| serde_json::to_value(colors).map_err(Into::into));
                                    reply(request_id, result)
                                });
                            }
                            Command::Devices => {
                                tasks.spawn(async move {
                                    let devices = tokio::task::spawn_blocking(player_core::playback::output_devices).await;
                                    let result = devices.map_err(anyhow::Error::from).and_then(|value| value)
                                        .map(|devices| Value::Array(devices.into_iter().map(|device| {
                                            json!({ "id": device.id, "name": device.name, "isDefault": device.is_default })
                                        }).collect()));
                                    reply(request_id, result)
                                });
                            }
                            command => {
                                let (send, recv) = oneshot::channel();
                                // 先按 WS 收包顺序入队，再并行等待确认，慢请求不阻碍接收进度。
                                if state.requests.send(Request { command, reply: send }).await.is_err() { break; }
                                tasks.spawn(async move {
                                    let result = recv.await.unwrap_or_else(|_| Err(anyhow::anyhow!("播放器服务已退出")));
                                    reply(request_id, result)
                                });
                            }
                        }
                    }
                    _ => {}
                }
                continue;
            }
        };
        // 单个慢窗口只影响自己的连接。继续广播给别的窗口，并限制挂住的写入。
        timeout(Duration::from_secs(5), writer.send(outgoing)).await??;
    }
    Ok(())
}

fn message(value: impl Serialize) -> Result<Message> {
    Ok(Message::Text(serde_json::to_string(&value)?.into()))
}

fn reply(request_id: String, result: Result<Value>) -> Reply {
    match result {
        Ok(value) => Reply::Ack {
            request_id,
            ok: true,
            value: Some(value),
            error: None,
        },
        Err(error) => Reply::Ack {
            request_id,
            ok: false,
            value: None,
            error: Some(error.to_string()),
        },
    }
}

fn update(previous: &View, current: &View) -> Value {
    let mut patch = json!({
        "transport": current.transport, "volume": current.volume, "muted": current.muted,
        "deviceId": current.device_id, "quality": current.quality, "preference": current.preference,
        "mode": current.mode, "userId": current.user_id
    });
    if previous.current != current.current {
        patch["current"] = json!(current.current);
    }
    if !Arc::ptr_eq(&previous.queue, &current.queue) {
        if previous.user_id != current.user_id
            || previous.queue.version() != current.queue.version()
            || previous.queue.mark_id() != current.queue.mark_id()
        {
            patch["queue"] = json!(current.queue);
        } else {
            patch["queueState"] = json!({
                "current": current.queue.current_id(), "repeat": current.queue.repeat(), "shuffle": current.queue.shuffle()
            });
        }
    }
    if !Arc::ptr_eq(&previous.history, &current.history) {
        patch["history"] = json!(current.history);
    }
    if match (&previous.colors, &current.colors) {
        (None, None) => false,
        (Some(old), Some(new)) => !Arc::ptr_eq(old, new),
        _ => true,
    } {
        patch["colors"] = json!(current.colors);
    }
    if match (&previous.lyric, &current.lyric) {
        (None, None) => false,
        (Some(old), Some(new)) => !Arc::ptr_eq(old, new),
        _ => true,
    } {
        patch["lyric"] = json!(current.lyric);
    }
    patch
}

struct Subscription {
    state: Arc<State>,
    id: u64,
    fps: u32,
}

impl Subscription {
    fn new(state: Arc<State>) -> Self {
        let id = state.next_connection.fetch_add(1, Relaxed);
        Self { state, id, fps: 0 }
    }

    fn set_fps(&mut self, fps: u32) {
        self.fps = fps.min(60);
        let mut subscriptions = self
            .state
            .spectrum_rates
            .lock()
            .expect("spectrum subscriptions");
        if self.fps == 0 {
            subscriptions.remove(&self.id);
        } else {
            subscriptions.insert(self.id, self.fps);
        }
        self.state
            .engine
            .set_spectrum_fps(subscriptions.values().copied().max().unwrap_or(0));
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.set_fps(0);
    }
}
