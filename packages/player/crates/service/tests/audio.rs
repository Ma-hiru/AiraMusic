use anyhow::{Context, Result};
use service::{
    Player,
    player::{
        AudioChange, AudioCommand as Cmd, AudioEvent as Event, AudioOutput, AudioStatus as Status,
    },
};
use tokio::{
    sync::broadcast::Receiver,
    time::{Duration, timeout},
};

mod common;

async fn wait(rx: &mut Receiver<AudioChange>, event: Event) -> AudioChange {
    timeout(Duration::from_secs(5), async {
        loop {
            let change = rx.recv().await.unwrap();
            if change.events.contains(&event) {
                return change;
            }
            assert!(!change.events.contains(&Event::Error), "{change:?}");
        }
    })
    .await
    .unwrap_or_else(|_| panic!("未收到 {event:?}"))
}

#[tokio::test]
async fn load_pause_seek_replay_stop() -> Result<()> {
    let file = common::sample()?;
    let player = Player::new(AudioOutput::Null)?;
    let mut rx = player.subscribe();
    player
        .execute(Cmd::Load {
            load_id: "A".into(),
            uri: file.to_str().context("path")?.into(),
            autoplay: false,
            start_time: 0.125,
        })
        .await?;
    wait(&mut rx, Event::LoadedData).await;
    wait(&mut rx, Event::Seeked).await;
    let state = player.snapshot().await?;
    assert!(state.paused);
    assert!((state.duration - 1.0).abs() < 0.01);
    assert!((state.current_time - 0.125).abs() < 0.04, "{state:?}");
    player.execute(Cmd::Play).await?;
    wait(&mut rx, Event::Playing).await;
    player.execute(Cmd::Pause).await?;
    assert!(wait(&mut rx, Event::Pause).await.state.paused);
    player.execute(Cmd::Seek { seconds: 0.72 }).await?;
    wait(&mut rx, Event::Seeked).await;
    player.execute(Cmd::Play).await?;
    let state = wait(&mut rx, Event::Ended).await.state;
    assert_eq!(state.status, Status::Ended);
    player.execute(Cmd::Seek { seconds: 0. }).await?;
    player.execute(Cmd::Play).await?;
    let state = wait(&mut rx, Event::Playing).await.state;
    assert_eq!(state.load_id.as_deref(), Some("A"));
    assert!(state.current_time < 0.25);
    player.execute(Cmd::Stop).await?;
    assert_eq!(
        wait(&mut rx, Event::Emptied).await.state.status,
        Status::Idle
    );
    assert!(player.snapshot().await?.load_id.is_none());
    player.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn replace_and_handle_error() -> Result<()> {
    let player = Player::new(AudioOutput::Null)?;
    let mut rx = player.subscribe();
    let file = common::sample()?;
    let uri = file.to_str().context("path")?;
    for (id, name) in [("A", uri), ("B", uri), ("C", uri)] {
        player
            .execute(Cmd::Load {
                load_id: id.into(),
                uri: name.into(),
                autoplay: true,
                start_time: 0.,
            })
            .await?;
    }
    while wait(&mut rx, Event::LoadStart)
        .await
        .state
        .load_id
        .as_deref()
        != Some("C")
    {}
    let state = wait(&mut rx, Event::Playing).await.state;
    assert_eq!(state.load_id.as_deref(), Some("C"));
    player
        .execute(Cmd::Load {
            load_id: "D".into(),
            uri: format!("{uri}-missing"),
            autoplay: true,
            start_time: 0.,
        })
        .await?;
    let state = wait(&mut rx, Event::Error).await.state;
    assert_eq!(state.load_id.as_deref(), Some("D"));
    assert!(state.error.is_some());
    assert!(
        player
            .execute(Cmd::Load {
                load_id: "E".into(),
                uri: "blob:test".into(),
                autoplay: true,
                start_time: 0.
            })
            .await
            .is_err()
    );
    player.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn volume_mute_rate_and_output() -> Result<()> {
    let player = Player::new(AudioOutput::Null)?;
    player.execute(Cmd::SetVolume { volume: 0.4 }).await?;
    player.execute(Cmd::SetMuted { muted: true }).await?;
    let state = player.snapshot().await?;
    assert!(state.muted);
    assert_eq!(state.volume, 0.4);
    player.execute(Cmd::SetVolume { volume: 2. }).await?;
    player.execute(Cmd::SetSpeed { speed: 1.5 }).await?;
    player
        .execute(Cmd::SetOutput {
            output: AudioOutput::Null,
        })
        .await?;
    let state = player.snapshot().await?;
    assert_eq!(state.speed, 1.5);
    assert_eq!(state.volume, 1.);
    assert!(!state.muted);
    assert!(player.execute(Cmd::SetSpeed { speed: 0. }).await.is_err());
    player.shutdown().await;
    Ok(())
}
