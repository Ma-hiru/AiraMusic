use super::ClientRole;
use crate::server::ServerStateShared;
use crate::websocket::connection::PlayerConnection;
use axum::{
    extract::{Query, State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use serde::Deserialize;

const MAX_MESSAGE_SIZE: usize = 128 * 1024;
const MAX_FRAME_SIZE: usize = 128 * 1024;

#[derive(Deserialize)]
pub(crate) struct ConnectQuery {
    #[serde(default)]
    role: ClientRole,
}

/// 原生客户端可用 Bearer
/// 浏览器通过 WebSocket 子协议传递令牌，避免访问密钥出现在 URL 和请求日志中
/// 只回显公开的 aira-player-v1，不回显密钥
pub(crate) async fn upgrade(
    State(shared): State<ServerStateShared>,
    Query(connect): Query<ConnectQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, StatusCode> {
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));

    let offered = headers
        .get_all(header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|h| h.split(','))
        .map(str::trim);

    let token = offered.filter_map(|v| v.strip_prefix("key.")).next();
    let required = match connect.role {
        ClientRole::Controller => &shared.key,
        ClientRole::Observer => &shared.observer_key,
    };
    if bearer.or(token) != Some(required.as_ref()) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let permit = if connect.role == ClientRole::Controller {
        Some(
            shared
                .controller
                .clone()
                .try_acquire_owned()
                .map_err(|_| StatusCode::CONFLICT)?,
        )
    } else {
        None
    };

    Ok(ws
        .protocols(["aira-player-v1"])
        .max_message_size(MAX_MESSAGE_SIZE)
        .max_frame_size(MAX_FRAME_SIZE)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            let stop = shared.stop.clone();
            tokio::select! {
                _ = stop.cancelled() => (),
                result =  PlayerConnection::handle(socket, shared.player, connect.role) => {
                    if result.is_err() { tracing::debug!("播放器连接已断开") }
                }
            }
        }))
}
