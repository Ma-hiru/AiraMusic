use super::Radio;
use crate::ipc::{
    model::{IPCTransport, IPCTransportNotifyData},
    std_io::IPCWithStdIO,
};
use crate::{
    libs::{WindowRegistry, WindowRole},
    model::radio::{RadioAction, RadioData},
    state::GlobalState,
};
use gpui::App;

pub fn notify(session: u32, track_id: Option<i64>, action: RadioAction, cx: &mut App) {
    let msg = IPCTransportNotifyData::Radio {
        session,
        track_id,
        action,
    };
    if let Err(e) = IPCWithStdIO::from_global(cx).notify(msg) {
        tracing::warn!("Radio IPC: {e}");
    }
}

pub fn receive(session: u32, id: Option<i64>, data: Option<RadioData>, cx: &mut App) {
    let Some(handle) = WindowRegistry::get_handle_by_role(cx, WindowRole::Radio)
        .and_then(|w| w.downcast::<Radio>())
    else {
        return;
    };
    let _ = handle.update(cx, move |this, win, cx| {
        if session != this.session {
            return;
        }
        let Some(data) = data else {
            win.remove_window();
            return;
        };
        if !matches!(data, RadioData::Settings(_)) && (id.is_none() || id != GlobalState::id(cx)) {
            return;
        }
        match data {
            RadioData::Settings(settings) => {
                this.background.update(cx, |bg, cx| {
                    bg.configure(settings.fluid, settings.speed, cx)
                });
                this.settings = settings;
            }
            RadioData::Lyrics { lines, tips } => GlobalState::set_timed_lyrics(cx, lines, tips),
            RadioData::Comments {
                items,
                failed,
                revision,
            } => {
                if this.expanded && this.revision == revision {
                    this.comments
                        .update(cx, |list, cx| list.set(items, failed, cx));
                }
            }
            RadioData::Meta(meta) => {
                win.set_window_title(&format!("{} · Aira Radio", meta.title));
                this.meta = meta;
                cx.notify();
            }
            RadioData::Likes(count) => {
                this.likes = count;
                cx.notify();
            }
        }
    });
}
