use crate::model::panel::{PanelAction, PanelData, PanelKind, TrayAnchor};
use crate::model::radio::{RadioAction, RadioData};
use crate::model::{player::*, theme::Theme, track::Track};
use gpui::{App, Global};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub type IPCHandler<T> = Box<dyn Fn(T) + Send + 'static>;

#[async_trait::async_trait]
pub trait IPCTransport: Sized + Global {
    fn notify(&mut self, data: IPCTransportNotifyData) -> anyhow::Result<()>;
    fn receive(&mut self, cb: IPCHandler<IPCTransportReceiveData>) -> u64;
    fn remove_callback(&mut self, id: u64);
    fn from_global(cx: &mut App) -> &mut Self {
        cx.global_mut::<Self>()
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[ts(export)]
pub enum IPCTransportReceiveData {
    Global(ReceiveGlobalData),
    OpenSpotlight(u32),
    ToggleSpotlight,
    OpenPanel {
        panel: PanelKind,
        session: u32,
        anchor: Option<TrayAnchor>,
    },
    ClosePanel {
        panel: PanelKind,
        session: u32,
    },
    Panel {
        panel: PanelKind,
        session: u32,
        track_id: Option<i64>,
        data: PanelData,
    },
    OpenRadio(u32),
    CloseRadio(u32),
    Radio {
        session: u32,
        track_id: Option<i64>,
        data: RadioData,
    },
    Osd(Osd),
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[ts(export)]
pub enum ReceiveGlobalData {
    AppMode {
        is_dev: bool,
    },
    Track(Track),
    Clear,
    Playback(Playback),
    Progress(Progress),
    Queue(Queue),
    Availability {
        revision: String,
        playable: Vec<bool>,
        liked: Vec<bool>,
    },
    Spotlight {
        enabled: bool,
        shortcut: String,
    },
    AutoPopups(bool),
    Notifications(bool),
    Theme(Theme),
    Position(i32),
    Recent(Vec<Track>),
    Lyrics {
        track_id: i64,
        lines: Vec<LyricLine>,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[ts(export)]
pub enum IPCTransportNotifyData {
    RendererReady,
    SpotlightOpened {
        request_id: u32,
        opened: bool,
    },
    Detail(NotifyDetailData),
    Player(PlayerCommand),
    Panel {
        panel: PanelKind,
        session: u32,
        track_id: Option<i64>,
        action: PanelAction,
    },
    Radio {
        session: u32,
        track_id: Option<i64>,
        action: RadioAction,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[ts(export)]
pub enum NotifyDetailData {
    Cover(i64),
    Artist(i64),
    Album(i64),
}
