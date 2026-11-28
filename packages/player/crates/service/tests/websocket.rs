use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    time::timeout,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};

struct Client {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    state: Value,
    sequence: u64,
}

impl Client {
    async fn connect(address: SocketAddr) -> Result<Self> {
        let (mut stream, _) = connect_async(format!("ws://{address}/ws")).await?;
        stream
            .send(Message::Text(
                json!({"type":"hello","version":1,"token":"test-token"})
                    .to_string()
                    .into(),
            ))
            .await?;
        let snapshot = receive(&mut stream).await?;
        assert_eq!(snapshot["type"], "snapshot");
        Ok(Self {
            stream,
            state: snapshot["state"].clone(),
            sequence: 0,
        })
    }

    async fn command(&mut self, command: Value) -> Result<Value> {
        self.sequence += 1;
        let request_id = self.sequence.to_string();
        self.stream
            .send(Message::Text(
                json!({
                    "type":"command", "requestId":request_id, "command":command
                })
                .to_string()
                .into(),
            ))
            .await?;
        loop {
            let message = self.read().await?;
            if message["type"] == "ack" && message["requestId"] == request_id {
                ensure!(
                    message["ok"] == true,
                    "command failed: {}",
                    message["error"]
                );
                return Ok(message["value"].clone());
            }
        }
    }

    async fn wait_for(&mut self, predicate: impl Fn(&Value) -> bool) -> Result<()> {
        timeout(Duration::from_secs(8), async {
            while !predicate(&self.state) {
                self.read().await?;
            }
            Ok(())
        })
        .await?
    }

    async fn read(&mut self) -> Result<Value> {
        let message = receive(&mut self.stream).await?;
        if message["type"] == "update" {
            for (key, value) in message["state"].as_object().context("update object")? {
                if key == "queueState" {
                    for (field, value) in value.as_object().context("queue state")? {
                        self.state["queue"][field] = value.clone();
                    }
                } else {
                    self.state[key] = value.clone();
                }
            }
        }
        Ok(message)
    }
}

async fn receive(stream: &mut WebSocketStream<MaybeTlsStream<TcpStream>>) -> Result<Value> {
    let message = timeout(Duration::from_secs(8), stream.next())
        .await?
        .context("websocket closed")??;
    Ok(serde_json::from_str(message.to_text()?)?)
}

#[derive(Clone)]
struct Fixture {
    address: SocketAddr,
    requests: Arc<Mutex<Vec<(String, String)>>>,
    wav: Arc<Vec<u8>>,
    png: Arc<Vec<u8>>,
}

async fn ncm_fixture() -> Result<(Fixture, tokio::task::JoinHandle<std::io::Result<()>>)> {
    let bind = TcpListener::bind("127.0.0.1:0").await?;
    let address = bind.local_addr()?;
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
        6,
        6,
        image::Rgb([51, 111, 211]),
    ))
    .write_to(&mut png, image::ImageFormat::Png)?;
    let fixture = Fixture {
        address,
        requests: Arc::default(),
        wav: Arc::new(sine_wave()),
        png: Arc::new(png.into_inner()),
    };
    let routes = Router::new()
        .route("/song/detail", get(|State(fixture): State<Fixture>, Query(query): Query<HashMap<String,String>>| async move {
            let id = query["ids"].parse::<u64>().unwrap();
            Json(json!({"code":200,"songs":[{"id":id,"name":format!("Fixture {id}"),"dt":10_000,
              "ar":[{"name":"Fixture artist"}],"al":{"name":"Fixture album","picUrl":format!("http://{}/cover.png",fixture.address)},
              "l":{"br":128_000},"h":{"br":320_000},"sq":{"br":900_000}}],"privileges":[{"pl":320_000}]}))
        }))
        .route("/song/url/v1", get(|State(fixture): State<Fixture>, headers: HeaderMap, Query(query): Query<HashMap<String,String>>| async move {
            let cookie = headers.get(header::COOKIE).and_then(|value| value.to_str().ok()).unwrap_or_default();
            let level = &query["level"];
            fixture.requests.lock().unwrap().push((cookie.to_owned(), level.clone()));
            Json(json!({"code":200,"data":[{"url":format!("http://{}/test.wav",fixture.address),"type":"wav","level":level}]}))
        }))
        .route("/test.wav", get(|State(fixture): State<Fixture>, headers: HeaderMap| async move {
            let wav = &fixture.wav;
            let start = headers.get(header::RANGE).and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("bytes="))
                .and_then(|value| value.split_once('-')?.0.parse::<usize>().ok());
            let response = Response::builder().header(header::CONTENT_TYPE, "audio/wav");
            if let Some(start) = start {
                response.status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, wav.len() - 1, wav.len()))
                    .body(Body::from(wav[start..].to_vec())).unwrap()
            } else {
                response.body(Body::from(wav.as_ref().clone())).unwrap()
            }
        }))
        .route("/cover.png", get(|State(fixture): State<Fixture>| async move {
            ([(header::CONTENT_TYPE, "image/png")], fixture.png.as_ref().clone())
        }))
        .with_state(fixture.clone());
    let task = tokio::spawn(async move { axum::serve(bind, routes).await });
    Ok((fixture, task))
}

fn sine_wave() -> Vec<u8> {
    let rate = 8_000_u32;
    let size = rate * 10 * 2;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(size + 36).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16_u32.to_le_bytes());
    wav.extend_from_slice(&1_u16.to_le_bytes());
    wav.extend_from_slice(&1_u16.to_le_bytes());
    wav.extend_from_slice(&rate.to_le_bytes());
    wav.extend_from_slice(&(rate * 2).to_le_bytes());
    wav.extend_from_slice(&2_u16.to_le_bytes());
    wav.extend_from_slice(&16_u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&size.to_le_bytes());
    for index in 0..size / 2 {
        let sample = (0.3
            * (index as f32 * 420.0 * std::f32::consts::TAU / rate as f32).sin()
            * i16::MAX as f32) as i16;
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

fn entry(id: u64) -> Value {
    json!({"trackId":id,"origin":{"kind":"other","sourceId":null}})
}

async fn start_player(fixture: &Fixture, folder: &PathBuf) -> Result<service::RunningService> {
    service::start(serde_json::from_value(json!({
        "token":"test-token", "origins":["https://aira.example"],
        "dataDir":folder, "ncmUrl":format!("http://{}/",fixture.address)
    }))?)
    .await
}

#[tokio::test]
async fn two_windows_share_state_and_resume_from_disk() -> Result<()> {
    let (fixture, ncm) = ncm_fixture().await?;
    let folder = std::env::temp_dir().join(format!(
        "aira-player-ws-{}-{}",
        std::process::id(),
        rand::random::<u64>()
    ));
    let service = start_player(&fixture, &folder).await?;
    let mut foreign = format!("ws://{}/ws", service.address).into_client_request()?;
    foreign
        .headers_mut()
        .insert(header::ORIGIN, "https://other.example".parse()?);
    assert!(matches!(
        connect_async(foreign).await,
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == StatusCode::FORBIDDEN
    ));
    let (mut bad_token, _) = connect_async(format!("ws://{}/ws", service.address)).await?;
    bad_token
        .send(Message::Text(
            json!({"type":"hello","version":1,"token":"wrong"})
                .to_string()
                .into(),
        ))
        .await?;
    assert!(receive(&mut bad_token).await.is_err());

    let mut main = Client::connect(service.address).await?;
    let mut other = Client::connect(service.address).await?;
    let account = json!({"type":"account","account":{"userId":42,"cookie":"MUSIC_U=fixture_cookie","vip":true}});
    main.command(account.clone()).await?;
    assert_eq!(main.state["userId"], 42);
    other
        .command(json!({"type":"quality","preference":"SQ"}))
        .await?;
    main.wait_for(|state| state["preference"] == "SQ").await?;
    main.command(json!({
        "type":"importLegacy", "queue":{"entries":[],"order":[],"current":null,"repeat":"off","shuffle":false,"markId":"legacy","version":0},
        "history":{"list":[{"track":entry(8),"playedMs":6_000,"playedAtMs":1234}]}, "positionMs":0, "volume":0.4
    })).await?;
    other
        .wait_for(|state| state["history"]["list"][0]["track"]["trackId"] == 8)
        .await?;
    other.command(json!({"type":"queueReplace","entries":[entry(10),entry(20)],"trackId":10,"markId":"fixtures","play":false})).await?;
    main.wait_for(|state| state["transport"]["status"] == "ready" && state["colors"].is_object())
        .await?;
    assert_eq!(main.state["queue"]["order"], json!([10, 20]));
    assert_eq!(main.state["quality"], "SQ");
    assert_eq!(
        main.state["current"]["summary"]["artists"][0],
        "Fixture artist"
    );
    assert_eq!(
        fixture.requests.lock().unwrap().as_slice(),
        &[("MUSIC_U=fixture_cookie".to_owned(), "lossless".to_owned())]
    );

    let session = main.state["transport"]["sessionId"].clone();
    main.command(json!({"type":"seek","positionMs":4000,"sessionId":session}))
        .await?;
    other
        .wait_for(|state| state["transport"]["seekVersion"].as_u64().unwrap_or(0) > 0)
        .await?;
    assert!((3900..=4100).contains(&other.state["transport"]["positionMs"].as_u64().unwrap()));
    main.stream.close(None).await?;
    other.command(json!({"type":"repeat","mode":"all"})).await?;
    assert_eq!(other.state["queue"]["repeat"], "all");
    other
        .command(json!({"type":"lyrics","trackId":10,"lyric":{"id":10,"data":[]}}))
        .await?;

    let third = Client::connect(service.address).await?;
    assert_eq!(third.state["queue"]["repeat"], "all");
    assert_eq!(third.state["lyric"]["id"], 10);
    service.shutdown_token().cancel();
    timeout(Duration::from_secs(5), service.wait()).await??;
    let disk = tokio::fs::read_to_string(folder.join("player-42.json")).await?;
    assert!(!disk.contains("fixture_cookie"));

    let service = start_player(&fixture, &folder).await?;
    let mut window = Client::connect(service.address).await?;
    assert!(
        window.state["queue"]["order"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    window.command(account).await?;
    assert_eq!(window.state["queue"]["order"], json!([10, 20]));
    assert_eq!(window.state["current"]["summary"]["name"], "Fixture 10");
    assert_eq!(window.state["queue"]["repeat"], "all");
    assert_eq!(window.state["history"]["list"][0]["playedMs"], 6_000);
    assert_eq!(window.state["transport"]["status"], "paused");
    assert!((3900..=4100).contains(&window.state["transport"]["positionMs"].as_u64().unwrap()));
    service.shutdown_token().cancel();
    timeout(Duration::from_secs(5), service.wait()).await??;
    tokio::fs::remove_dir_all(folder).await?;
    ncm.abort();
    Ok(())
}
