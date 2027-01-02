use super::{ClientRole, Message, Request, Subscriptions, binary::FORMAT};
use crate::{
    Player,
    analyzer::Analyzer,
    player::{AudioCommand, SampleStream},
};
use anyhow::Result;
use axum::extract::ws::{Message as Frame, WebSocket};
use tokio::{sync::broadcast::error::RecvError, time::Duration};

#[derive(Default)]
struct Streams {
    options: Subscriptions,
    samples: Option<SampleStream>,
    analyzer: Analyzer,
}
impl Streams {
    pub async fn subscribe(&mut self, player: &Player, options: Subscriptions) -> Result<()> {
        // 校验和注册都成功才替换旧配置。只修改柱数也要重建 FFT 和窗口缓冲。
        options.validate()?;
        self.samples = if options.binary() {
            Some(player.samples().await?)
        } else {
            None
        };
        self.analyzer = Analyzer::default();
        self.options = options;
        Ok(())
    }
}

pub struct PlayerConnection;
impl PlayerConnection {
    async fn write(ws: &mut WebSocket, frame: Frame) -> Result<()> {
        tokio::time::timeout(Duration::from_secs(3), ws.send(frame)).await??;
        Ok(())
    }

    async fn send(ws: &mut WebSocket, message: Message) -> Result<()> {
        Self::write(ws, Frame::Text(serde_json::to_string(&message)?.into())).await
    }

    async fn handle_request(
        player: &Player,
        stream: &mut Streams,
        role: ClientRole,
        text: &str,
    ) -> Message {
        let request = match serde_json::from_str::<Request>(text) {
            Ok(req) => req,
            Err(_) => {
                // 尽量让调用方能结束对应的回调，错误文本不拼接可能带密钥的原始 URI。
                let request_id = serde_json::from_str::<serde_json::Value>(text)
                    .ok()
                    .and_then(|v| v.get("requestId")?.as_str().map(str::to_owned));
                return Message::Error {
                    request_id,
                    message: "无效的播放器请求".into(),
                };
            }
        };
        match request {
            Request::Command {
                request_id,
                command,
            } => {
                if role == ClientRole::Observer
                    && !matches!(
                        command,
                        AudioCommand::GetState | AudioCommand::GetOutputDevices
                    )
                {
                    return Message::Error {
                        request_id: Some(request_id),
                        message: "只读连接不能控制播放".into(),
                    };
                }
                match player.execute(command).await {
                    Ok(result) => Message::Reply { request_id, result },
                    Err(e) => Message::Error {
                        request_id: Some(request_id),
                        message: e.to_string(),
                    },
                }
            }
            Request::Subscribe {
                request_id,
                subscriptions,
            } => match stream.subscribe(player, subscriptions).await {
                Err(e) => Message::Error {
                    request_id: Some(request_id),
                    message: e.to_string(),
                },
                Ok(()) => Message::Subscribed {
                    request_id,
                    subscriptions,
                    format: FORMAT,
                },
            },
        }
    }

    pub(super) async fn handle(mut ws: WebSocket, player: Player, role: ClientRole) -> Result<()> {
        // 先订阅再取快照，两个动作之间产生的事件按 revision 去重，避免连接时漏掉换源。
        let mut changes = player.subscribe();
        let state = player.snapshot().await?;
        let mut revision = state.revision;
        Self::send(&mut ws, Message::Snapshot { state }).await?;

        let mut streams = Streams::default();
        loop {
            tokio::select! {
                frame = ws.recv() => {
                    let Some(frame) = frame else { break };
                    let response = match frame? {
                        Frame::Text(t) => Self::handle_request(&player, &mut streams,role, &t).await,
                        Frame::Close(_) => break,
                        Frame::Ping(_) | Frame::Pong(_) => continue,
                        Frame::Binary(_) => Message::Error {
                            request_id: None,
                            message: "控制消息必须是 JSON 文本".into(),
                        },
                    };
                    Self::send(&mut ws, response).await?;
                }
                result = changes.recv() => {
                    match result {
                        Ok(mut change) => {
                            if change.state.revision <= revision { continue }
                            revision = change.state.revision;
                            if !streams.options.events { change.events.clear() }
                            if streams.options.state || !change.events.is_empty() {
                                Self::send(&mut ws, Message::Change { change }).await?;
                            }
                        }
                        Err(RecvError::Lagged(_)) => {
                            let state = player.snapshot().await?;
                            revision = state.revision;
                            if streams.options.state || streams.options.events {
                                Self::send(&mut ws, Message::Snapshot { state }).await?;
                            }
                        }
                        Err(RecvError::Closed) => break,
                    }
                }
                // select 也会构造被禁用分支的 future，因此在 async 内取出 receiver
                sample = async { streams.samples.as_mut().unwrap().recv().await }, if streams.samples.is_some() => {
                    match sample {
                        Ok(block) => {
                            for bytes in streams.analyzer.feed(&block, streams.options) {
                                Self::write(&mut ws, Frame::Binary(bytes)).await?;
                            }
                        }
                        Err(RecvError::Lagged(_)) => {
                            // 可视化允许丢帧，慢连接不补播积压的旧 PCM。
                            streams.samples = Some(streams.samples.as_ref().unwrap().resubscribe());
                            streams.analyzer = Analyzer::default();
                        }
                        Err(RecvError::Closed) => break,
                    }
                }
            }
        }

        Ok(())
    }
}
