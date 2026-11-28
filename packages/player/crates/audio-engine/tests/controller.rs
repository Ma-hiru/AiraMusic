use anyhow::{Context, Result};
use audio_engine::{
    controller::{
        AudioCommand, AudioEngine, AudioEventKind, AudioInput, PlaybackSnapshot, PlaybackState,
    },
    error::DecodeError,
};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    net::TcpListener,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::Duration,
};
use tokio::{sync::oneshot, time::timeout};

const WAIT: Duration = Duration::from_secs(5);
static FILE_ID: AtomicU64 = AtomicU64::new(0);

struct WaveFile(PathBuf);

impl WaveFile {
    fn new() -> Result<Self> {
        // 一秒的 8 kHz 单声道静音。只验证控制与定位，测试机器无需输出设备。
        let data_size = 16_000u32;
        let path = std::env::temp_dir().join(format!(
            "aira-controller-{}-{}.wav",
            std::process::id(),
            FILE_ID.fetch_add(1, Ordering::Relaxed),
        ));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        let wave = Self(path);
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data_size).to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&[1, 0, 1, 0]);
        bytes.extend_from_slice(&8_000u32.to_le_bytes());
        bytes.extend_from_slice(&16_000u32.to_le_bytes());
        bytes.extend_from_slice(&[2, 0, 16, 0]);
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_size.to_le_bytes());
        bytes.resize(bytes.len() + data_size as usize, 0);
        file.write_all(&bytes)?;
        Ok(wave)
    }

    fn load(&self) -> AudioCommand {
        AudioCommand::Load {
            input: AudioInput::Local {
                path: self.0.clone(),
                format_hint: None,
            },
        }
    }
}

impl Drop for WaveFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

async fn wait_for(
    engine: &AudioEngine,
    predicate: impl FnMut(&PlaybackSnapshot) -> bool,
) -> Result<PlaybackSnapshot> {
    let mut states = engine.subscribe_state();
    let state = timeout(WAIT, states.wait_for(predicate)).await??;
    Ok(state.clone())
}

#[tokio::test]
async fn seek_preserves_pause_and_volume_survives_stop() -> Result<()> {
    let wave = WaveFile::new()?;
    let engine = AudioEngine::new()?;
    let mut events = engine.subscribe();
    engine.execute(wave.load()).await?;

    let ready = wait_for(&engine, |state| state.state == PlaybackState::Ready).await?;
    assert_eq!(ready.duration, Some(Duration::from_secs(1)));
    assert!(ready.seekable);
    assert_eq!(ready.output_format, None);
    let loading_event = timeout(WAIT, events.recv()).await??;
    assert!(matches!(
        loading_event.kind,
        AudioEventKind::StateChanged(PlaybackState::Loading)
    ));
    let ready_event = timeout(WAIT, events.recv()).await??;
    assert_eq!(ready.sequence, ready_event.sequence);
    assert_eq!(ready.session_id, ready_event.session_id);

    engine.execute(AudioCommand::Pause).await?;
    let position = Duration::from_millis(500);
    engine.execute(AudioCommand::Seek { position }).await?;
    let paused = wait_for(&engine, |state| {
        state.state == PlaybackState::Paused && state.position == position
    })
    .await?;
    assert_eq!(paused.session_id, ready.session_id);
    assert_eq!(paused.output_format, None);
    let invalid_seek = engine
        .execute(AudioCommand::Seek {
            position: Duration::from_secs(2),
        })
        .await
        .expect_err("reject a seek past the media duration");
    assert!(matches!(
        invalid_seek.downcast_ref::<DecodeError>(),
        Some(DecodeError::SeekOutOfRange)
    ));
    assert_eq!(engine.snapshot(), paused);

    let end = ready.duration.context("missing WAV duration")?;
    engine.execute(AudioCommand::Seek { position: end }).await?;
    wait_for(&engine, |state| {
        state.state == PlaybackState::Paused && state.position == end
    })
    .await?;
    engine.execute(AudioCommand::Play).await?;
    wait_for(&engine, |state| state.state == PlaybackState::Ended).await?;
    engine.execute(AudioCommand::Seek { position }).await?;
    wait_for(&engine, |state| {
        state.state == PlaybackState::Paused && state.position == position
    })
    .await?;

    engine
        .execute(AudioCommand::SetVolume { volume: 0.25 })
        .await?;
    engine.execute(AudioCommand::Stop).await?;
    let stopped = engine.snapshot();
    assert_eq!(stopped.state, PlaybackState::Idle);
    assert_eq!(stopped.session_id, None);
    assert_eq!(stopped.volume, 0.25);
    assert_eq!(stopped.position, Duration::ZERO);
    Ok(())
}

#[tokio::test]
async fn replacing_a_stalled_http_source_disconnects_it() -> Result<()> {
    let wave = WaveFile::new()?;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let address = listener.local_addr()?;
    let (started, response_started) = oneshot::channel();
    let (finished, disconnected) = oneshot::channel();
    thread::spawn(move || {
        let result = (|| -> Result<()> {
            let (mut stream, _) = listener.accept()?;
            stream.set_read_timeout(Some(WAIT))?;
            let mut reader = BufReader::new(&mut stream);
            let mut line = String::new();
            loop {
                line.clear();
                let read = reader.read_line(&mut line)?;
                if read == 0 || line == "\r\n" {
                    break;
                }
            }
            // 只送响应头和部分文件头，解码器探测时会等待更多字节。
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 16044\r\n\r\nRIFF")?;
            let _ = started.send(());
            match stream.read(&mut [0; 1]) {
                Ok(0) => Ok(()),
                Err(error) if error.kind() == ErrorKind::ConnectionReset => Ok(()),
                Err(error) => Err(error.into()),
                Ok(_) => anyhow::bail!("expected the stalled HTTP connection to close"),
            }
        })();
        let _ = finished.send(result);
    });

    let engine = AudioEngine::new()?;
    engine
        .execute(AudioCommand::Load {
            input: AudioInput::Http {
                url: format!("http://{address}/audio.wav"),
                headers: Vec::new(),
                format_hint: None,
            },
        })
        .await?;
    let old_id = engine
        .snapshot()
        .session_id
        .context("missing HTTP session ID")?;
    timeout(WAIT, response_started).await??;
    engine.execute(wave.load()).await?;
    let ready = wait_for(&engine, |state| state.state == PlaybackState::Ready).await?;
    assert!(ready.session_id.is_some_and(|id| id > old_id));
    timeout(WAIT, disconnected).await???;
    assert_eq!(engine.snapshot(), ready);
    Ok(())
}
