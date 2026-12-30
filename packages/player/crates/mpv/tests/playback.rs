use mpv::{MpvPlayer, MpvPlayerEvent as Event, MpvPlayerOutput};
use rsmpv::Error;
use std::{
    fs,
    sync::{
        Arc,
        mpsc::{self, Receiver},
    },
    time::{Duration, Instant},
};
use tokio::time::timeout;

const LIMIT: Duration = Duration::from_secs(5);

// 生成 1 秒、16 kHz、单声道、16 位 PCM 静音。测试经过真实的解封装和解码，
// 不依赖仓库外的音频、网络、ffmpeg 命令行或机器上的默认输出设备。
fn silent_wav() -> tempfile::TempPath {
    let file = tempfile::Builder::new()
        .prefix("静音 sample ")
        .suffix(".wav")
        .tempfile()
        .unwrap()
        .into_temp_path();
    let mut wav = b"RIFF".to_vec();
    wav.extend(32036u32.to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(16000u32.to_le_bytes());
    wav.extend(32000u32.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(32000u32.to_le_bytes());
    wav.resize(44 + 32000, 0);
    fs::write(&file, wav).unwrap();
    file
}

fn callbacks() -> rsmpv::Result<(Arc<MpvPlayer>, Receiver<Event>)> {
    let player = Arc::new(MpvPlayer::with_output(MpvPlayerOutput::Null)?);
    let (send, events) = mpsc::channel();
    player.on_event(move |event| {
        let _ = send.send(event);
    });
    Ok((player, events))
}

fn until(events: &Receiver<Event>, expected: impl Fn(Event) -> bool) -> Event {
    let start = Instant::now();
    loop {
        let event = events
            .recv_timeout(LIMIT.saturating_sub(start.elapsed()))
            .expect("未收到预期回调");
        if expected(event) {
            return event;
        }
        assert!(
            !matches!(
                event,
                Event::Error { .. }
                    | Event::Ended(_)
                    | Event::Stopped { .. }
                    | Event::QueueOverflow
                    | Event::Shutdown
            ),
            "意外的事件 {event:?}"
        );
    }
}

#[test]
fn callback_pause_seek_resume_and_finish() -> rsmpv::Result<()> {
    let file = silent_wav();
    let (player, events) = callbacks()?;
    assert_eq!(player.duration()?, None);
    assert_eq!(player.position()?, None);
    let entry = player.load(file.to_str().unwrap())?;
    assert_eq!(events.recv_timeout(LIMIT).unwrap(), Event::LoadStart(entry));
    until(&events, |e| e == Event::Loaded(entry));
    until(&events, |e| e == Event::Play(entry));
    until(
        &events,
        |e| matches!(e, Event::TimeUpdate { id, position } if id == entry && !position.is_zero()),
    );
    player.pause()?;
    until(&events, |e| e == Event::Pause(entry));
    assert!(player.is_paused()?);
    assert_eq!(player.duration()?, Some(Duration::from_secs(1)));
    let target = Duration::from_millis(600);
    player.seek(target)?;
    until(&events, |e| e == Event::Seeking(entry));
    until(&events, |e| e == Event::Seeked(entry));
    assert!(player.position()?.unwrap().abs_diff(target) < Duration::from_millis(30));
    player.resume()?;
    until(&events, |e| e == Event::Play(entry));
    assert!(!player.is_paused()?);
    until(&events, |e| e == Event::Ended(entry));
    Ok(())
}

#[test]
fn replacing_the_same_path_distinguishes_old_and_new_events() -> rsmpv::Result<()> {
    let file = silent_wav();
    let path = file.to_str().unwrap();
    let (player, events) = callbacks()?;
    player.pause()?;
    let first = player.load(path)?;
    until(&events, |e| e == Event::Loaded(first));
    let second = player.load(path)?;
    assert_ne!(first, second);
    until(&events, |e| {
        e == Event::Stopped {
            id: first,
            reason: rsmpv::EndFileReason::Stop,
        }
    });
    until(&events, |e| e == Event::LoadStart(second));
    until(&events, |e| e == Event::Loaded(second));
    until(&events, |e| e == Event::Pause(second));
    player.stop()?;
    until(&events, |e| {
        e == Event::Stopped {
            id: second,
            reason: rsmpv::EndFileReason::Stop,
        }
    });
    Ok(())
}

#[tokio::test]
async fn failed_load_reports_the_entry_and_allows_recovery() -> rsmpv::Result<()> {
    let file = silent_wav();
    let mut player = MpvPlayer::with_output(MpvPlayerOutput::Null)?;
    let missing = player.load(&format!("{}.missing", file.display()))?;
    assert_eq!(
        timeout(LIMIT, player.next_event()).await.unwrap(),
        Event::LoadStart(missing)
    );
    assert!(
        matches!(timeout(LIMIT, player.next_event()).await.unwrap(), Event::Error { id, .. } if id == missing)
    );
    let entry = player.load(file.to_str().unwrap())?;
    assert_eq!(
        timeout(LIMIT, player.next_event()).await.unwrap(),
        Event::LoadStart(entry)
    );
    assert_eq!(
        timeout(LIMIT, player.next_event()).await.unwrap(),
        Event::Loaded(entry)
    );
    Ok(())
}

#[test]
fn callback_can_control_player_and_unregister_itself() -> rsmpv::Result<()> {
    let file = silent_wav();
    let player = Arc::new(MpvPlayer::with_output(MpvPlayerOutput::Null)?);
    let weak = Arc::downgrade(&player);
    let (send, recv) = mpsc::channel();
    player.on_event(move |event| {
        let Some(player) = weak.upgrade() else { return };
        if let Event::Play(_) = event {
            player.pause().unwrap();
        } else if let Event::Pause(id) = event {
            player.clear_event_callback();
            send.send(id).unwrap();
        }
    });
    let entry = player.load(file.to_str().unwrap())?;
    assert_eq!(recv.recv_timeout(LIMIT).unwrap(), entry);
    assert!(player.is_paused()?);
    Ok(())
}

#[test]
fn pcm_contains_real_interleaved_samples_and_can_be_cleared() -> rsmpv::Result<()> {
    let file = silent_wav();
    // 改成 8 kHz 双声道，左右声道使用相反符号的样本以检测交错顺序。
    let mut wav = fs::read(&file).unwrap();
    wav[22..24].copy_from_slice(&2u16.to_le_bytes());
    wav[24..28].copy_from_slice(&8000u32.to_le_bytes());
    wav[32..34].copy_from_slice(&4u16.to_le_bytes());
    for frame in wav[44..].as_chunks_mut::<4>().0 {
        frame.copy_from_slice(&[0, 64, 0, 192]);
    }
    fs::write(&file, wav).unwrap();
    let (player, events) = callbacks()?;
    let (send, recv) = mpsc::channel();
    let weak = Arc::downgrade(&player);
    player.on_pcm(move |frame| {
        weak.upgrade().unwrap().clear_pcm_callback();
        send.send((
            frame.id,
            frame.sample_rate,
            frame.channels,
            frame.position,
            frame.samples[..4].to_vec(),
        ))
        .unwrap();
    })?;
    let id = player.load(file.to_str().unwrap())?;
    let block = recv.recv_timeout(LIMIT).unwrap();
    assert_eq!(
        block,
        (
            id,
            8000,
            2,
            Some(Duration::ZERO),
            vec![0.5, -0.5, 0.5, -0.5]
        )
    );
    until(&events, |e| e == Event::Ended(id));
    assert!(recv.try_recv().is_err());
    Ok(())
}

#[test]
fn slow_pcm_consumer_does_not_block_playback_or_events() -> rsmpv::Result<()> {
    let file = silent_wav();
    let (player, events) = callbacks()?;
    let (started, ready) = mpsc::channel();
    let (send, release) = mpsc::channel::<()>();
    player.on_pcm(move |_| {
        let _ = started.send(());
        let _ = release.recv_timeout(LIMIT);
    })?;
    let entry = player.load(file.to_str().unwrap())?;
    ready.recv_timeout(LIMIT).unwrap();
    until(&events, |e| e == Event::Ended(entry));
    drop(send);
    player.clear_pcm_callback();
    Ok(())
}

#[test]
fn output_can_be_changed_without_replacing_the_player() -> rsmpv::Result<()> {
    let player = MpvPlayer::new()?;
    assert_eq!(player.output(), MpvPlayerOutput::System);
    player.set_output(MpvPlayerOutput::Null)?;
    assert_eq!(player.output(), MpvPlayerOutput::Null);
    assert!(
        player
            .set_output(MpvPlayerOutput::Device("nonexistent-id".into()))
            .is_err()
    );
    assert_eq!(player.output(), MpvPlayerOutput::Null);
    player.set_output(MpvPlayerOutput::System)?;
    Ok(())
}

#[test]
fn validates_controls_before_sending_them_to_mpv() -> rsmpv::Result<()> {
    let player = MpvPlayer::with_output(MpvPlayerOutput::Null)?;
    assert_eq!(player.load(""), Err(Error::InvalidParameter));
    assert_eq!(player.load("bad\0file"), Err(Error::InteriorNul));
    player.set_volume(2.0)?;
    assert_eq!(player.volume()?, 1.0);
    player.set_volume(0.25)?;
    assert_eq!(player.set_volume(f32::NAN), Err(Error::InvalidParameter));
    assert_eq!(player.volume()?, 0.25);
    player.set_speed(1.5)?;
    assert_eq!(player.set_speed(0.0), Err(Error::InvalidParameter));
    assert_eq!(
        player.set_speed(f64::INFINITY),
        Err(Error::InvalidParameter)
    );
    assert_eq!(player.speed()?, 1.5);
    Ok(())
}

#[test]
#[ignore = "需要系统音频设备，使用静音 WAV 测试运行中切换"]
fn switch_from_null_to_default_device_while_playing() -> rsmpv::Result<()> {
    let file = silent_wav();
    let default = MpvPlayerOutput::output_devices()
        .unwrap()
        .into_iter()
        .find(|d| d.is_default)
        .unwrap();
    let (player, events) = callbacks()?;
    let id = player.load(file.to_str().unwrap())?;
    until(&events, |e| e == Event::Play(id));
    player.set_output(MpvPlayerOutput::Device(default.id.clone()))?;
    until(
        &events,
        |e| matches!(e, Event::TimeUpdate { id: current, position } if current == id && position > Duration::from_millis(300)),
    );
    assert_eq!(player.output(), MpvPlayerOutput::Device(default.id));
    until(&events, |e| e == Event::Ended(id));
    Ok(())
}

#[test]
fn last_handle_can_be_released_on_the_event_thread() -> rsmpv::Result<()> {
    let file = silent_wav();
    let player = Arc::new(MpvPlayer::with_output(MpvPlayerOutput::Null)?);
    let weak = Arc::downgrade(&player);
    let (ready, entered) = mpsc::channel();
    let (finished, done) = mpsc::channel();
    let gate = Arc::new(std::sync::Barrier::new(2));
    let release = gate.clone();
    player.on_event(move |event| {
        if let Event::Play(_) = event {
            let last = weak.upgrade().unwrap();
            ready.send(()).unwrap();
            release.wait();
            drop(last);
            finished.send(()).unwrap();
        }
    });
    player.load(file.to_str().unwrap())?;
    entered.recv_timeout(LIMIT).unwrap();
    drop(player);
    gate.wait();
    done.recv_timeout(LIMIT).unwrap();
    Ok(())
}
