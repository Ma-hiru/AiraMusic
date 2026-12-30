mod common;
use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use service::{
    ServerConfig,
    player::{AudioOutput, AudioStatus},
    server::{Server, start_with_output},
    websocket::{Message, binary::FORMAT},
};
use tokio::{
    net::TcpStream,
    time::{Duration, timeout},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Error, Message as Frame, client::IntoClientRequest},
};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn server() -> Result<Server> {
    start_with_output(
        ServerConfig {
            port: 0,
            key: "service-test".into(),
        },
        AudioOutput::Null,
    )
    .await
}

async fn connect(server: &Server, role: &str, key: &str) -> Result<Socket, Error> {
    let mut req = format!("ws://{}/ws?role={role}", server.addr).into_client_request()?;
    req.headers_mut().insert(
        "sec-websocket-protocol",
        format!("aira-player-v1, key.{key}").parse().unwrap(),
    );
    let (socket, response) = connect_async(req).await?;
    assert_eq!(
        response.headers()["sec-websocket-protocol"],
        "aira-player-v1"
    );
    Ok(socket)
}

async fn recv(socket: &mut Socket) -> Result<Frame> {
    Ok(timeout(Duration::from_secs(4), socket.next())
        .await?
        .context("断开")??)
}
async fn message(socket: &mut Socket) -> Result<Message> {
    let text = recv(socket).await?.into_text()?;
    assert!(!text.contains("service-test"));
    Ok(serde_json::from_str(&text)?)
}
async fn send(socket: &mut Socket, value: Value) -> Result<()> {
    socket.send(Frame::Text(value.to_string().into())).await?;
    Ok(())
}

#[tokio::test]
async fn handshake_and_role_permissions() -> Result<()> {
    let server = server().await?;
    assert!(
        matches!(connect(&server,"controller","wrong").await,Err(Error::Http(res)) if res.status()==401)
    );
    let mut controller = connect(&server, "controller", "service-test").await?;
    assert!(
        matches!(message(&mut controller).await?,Message::Snapshot{state} if state.status==AudioStatus::Idle)
    );
    assert!(
        matches!(connect(&server,"controller","service-test").await,Err(Error::Http(res)) if res.status()==409)
    );
    let mut observer = connect(&server, "observer", "service-test").await?;
    assert!(matches!(
        message(&mut observer).await?,
        Message::Snapshot { .. }
    ));
    let volume =
        json!({"type":"command","requestId":"v","command":{"method":"setVolume","volume":0.2}});
    send(&mut observer, volume.clone()).await?;
    assert!(
        matches!(message(&mut observer).await?,Message::Error{request_id:Some(id),..} if id=="v")
    );
    send(&mut controller, volume).await?;
    assert!(
        matches!(message(&mut controller).await?,Message::Reply{request_id,..} if request_id=="v")
    );
    assert!(
        matches!(message(&mut observer).await?,Message::Change{change} if change.state.volume==0.2)
    );
    send(
        &mut observer,
        json!({"type":"subscribe","requestId":"bad","subscriptions":{"spectrum":{"fftSize":1023}}}),
    )
    .await?;
    assert!(
        matches!(message(&mut observer).await?,Message::Error{request_id:Some(id),..} if id=="bad")
    );
    let mut late = connect(&server, "observer", "service-test").await?;
    assert!(matches!(message(&mut late).await?,Message::Snapshot{state} if state.volume==0.2));
    server.shutdown().await
}

#[tokio::test]
async fn binary_spectrum_waveform_pcm_and_unsubscribe() -> Result<()> {
    let server = server().await?;
    let file = common::sample()?;
    let mut observer = connect(&server, "observer", "service-test").await?;
    message(&mut observer).await?;
    send(
        &mut observer,
        json!({"type":"subscribe","requestId":"s","subscriptions":{
            "events":false,"state":false,"pcm":true,"waveform":true,
            "spectrum":{"fftSize":2048,"numBands":60,"withPeaks":true,"fpsLimit":60}
        }}),
    )
    .await?;
    assert!(
        matches!(message(&mut observer).await?,Message::Subscribed{format,..} if format.version==1)
    );
    // 另一个窗口使用底栏的 300 柱配置，验证订阅不会互相覆盖。
    let mut bar = connect(&server, "observer", "service-test").await?;
    message(&mut bar).await?;
    send(
        &mut bar,
        json!({"type":"subscribe","requestId":"bar","subscriptions":{
            "events":false,"state":false,"spectrum":{"numBands":300}
        }}),
    )
    .await?;
    assert!(matches!(
        message(&mut bar).await?,
        Message::Subscribed { .. }
    ));
    let mut controller = connect(&server, "controller", "service-test").await?;
    message(&mut controller).await?;
    send(&mut controller,json!({"type":"command","requestId":"start","command":{
        "method":"load","uri":file.to_str().unwrap(),"loadId":"sample","autoplay":true,"startTime":0
    }})).await?;
    assert!(matches!(
        message(&mut controller).await?,
        Message::Reply { .. }
    ));
    let mut seen = [false; 3];
    for _ in 0..64 {
        let Frame::Binary(bytes) = recv(&mut observer).await? else {
            panic!("未订阅 JSON 事件")
        };
        let kind = bytes[0];
        assert_eq!(bytes[1], FORMAT.version);
        let count = u16::from_le_bytes(bytes[2..4].try_into()?) as usize;
        let time = f64::from_le_bytes(bytes[8..16].try_into()?);
        assert!((0.0..=1.0).contains(&time));
        let offset = if kind == FORMAT.pcm { 24 } else { 16 };
        assert_eq!(bytes.len(), offset + count * 4);
        let values: Vec<_> = bytes[offset..]
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .map(f32::from_le_bytes)
            .collect();
        assert!(values.iter().all(|v| v.is_finite()));
        if kind == FORMAT.pcm {
            assert!(u32::from_le_bytes(bytes[16..20].try_into()?) > 0);
            assert!(u16::from_le_bytes(bytes[20..22].try_into()?) > 0);
        } else if kind == FORMAT.waveform {
            assert_eq!(count, 2048)
        } else {
            assert_eq!(kind, FORMAT.spectrum);
            assert_eq!(count, 120);
            assert!(values.iter().any(|v| *v > 0.));
            assert!(values.as_chunks::<2>().0.iter().all(|p| p[1] >= p[0]));
        }
        seen[kind as usize - 1] = true;
        if seen.iter().all(|v| *v) {
            break;
        }
    }
    assert_eq!(seen, [true; 3]);
    let Frame::Binary(bands) = recv(&mut bar).await? else {
        panic!("未收到底栏频谱")
    };
    assert_eq!(bands[0], FORMAT.spectrum);
    assert_eq!(bands.len(), FORMAT.header_bytes as usize + 300 * 4);
    send(&mut observer,json!({"type":"subscribe","requestId":"off","subscriptions":{"state":false,"events":false}})).await?;
    while !matches!(recv(&mut observer).await?, Frame::Text(_)) {}
    assert!(
        timeout(Duration::from_millis(100), observer.next())
            .await
            .is_err()
    );
    server.shutdown().await
}

#[tokio::test]
async fn http_uri_is_playable_but_never_published() -> Result<()> {
    let file = common::sample()?;
    let wav = axum::body::Bytes::from(std::fs::read(&file)?);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let uri = format!(
        "http://{}/sample.wav?key=private-url-key",
        listener.local_addr()?
    );
    let fixture = tokio::spawn(async move {
        let app = axum::Router::new().route(
            "/sample.wav",
            axum::routing::get(async move || ([("content-type", "audio/wav")], wav)),
        );
        axum::serve(listener, app).await.unwrap();
    });
    let server = server().await?;
    let mut client = connect(&server, "controller", "service-test").await?;
    message(&mut client).await?;
    send(
        &mut client,
        json!({"type":"command","requestId":"remote","command":{
            "method":"load","uri":uri,"loadId":"remote","autoplay":true,"startTime":0
        }}),
    )
    .await?;
    timeout(Duration::from_secs(5), async {
        loop {
            let text = recv(&mut client).await?.into_text()?;
            assert!(!text.contains("private-url-key"));
            if let Message::Change { change } = serde_json::from_str(&text)? {
                assert_ne!(change.state.status, AudioStatus::Error, "{change:?}");
                if change.state.status == AudioStatus::Playing {
                    break;
                }
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    fixture.abort();
    server.shutdown().await
}
