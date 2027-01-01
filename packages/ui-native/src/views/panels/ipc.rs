use super::{Body, Panel};
use crate::ipc::{
    model::{IPCTransport, IPCTransportNotifyData},
    std_io::IPCWithStdIO,
};
use crate::{
    libs::WindowRegistry,
    model::panel::{PanelAction, PanelData, PanelKind},
    state::GlobalState,
};
use gpui::App;

pub fn notify(
    panel: PanelKind,
    session: u32,
    track_id: Option<i64>,
    action: PanelAction,
    cx: &mut App,
) {
    let msg = IPCTransportNotifyData::Panel {
        panel,
        session,
        track_id,
        action,
    };
    if let Err(error) = IPCWithStdIO::from_global(cx).notify(msg) {
        tracing::warn!("panel IPC: {error}");
    }
}

pub fn receive(
    kind: PanelKind,
    session: u32,
    id: Option<i64>,
    data: Option<PanelData>,
    cx: &mut App,
) {
    let Some(w) =
        WindowRegistry::get_handle_by_role(cx, kind.role()).and_then(|w| w.downcast::<Panel>())
    else {
        return;
    };
    let _ = w.update(cx, move |this, win, cx| {
        if this.session != session {
            return;
        }
        let Some(data) = data else {
            win.remove_window();
            return;
        };
        match (&mut this.body, data) {
            (_, PanelData::Settings(settings)) => {
                if let Some(bg) = &this.background {
                    bg.update(cx, |bg, cx| {
                        bg.configure(settings.fluid, settings.speed, cx)
                    });
                }
                match &mut this.body {
                    Body::Mini(m) => m.progress.update(cx, |bar, cx| {
                        bar.wave = settings.wave;
                        cx.notify()
                    }),
                    Body::Lyric(d) => d.configure(&settings, cx),
                    Body::Tray(_) => {}
                }
                this.settings = settings;
            }
            (Body::Mini(m), PanelData::Mini(meta)) if id == GlobalState::id(cx) => m.state = meta,
            (
                Body::Lyric(d),
                PanelData::Lyrics {
                    lines,
                    tips,
                    versions,
                },
            ) if id.is_some() && id == GlobalState::id(cx) => {
                d.versions = versions;
                GlobalState::set_timed_lyrics(cx, lines, tips);
            }
            _ => return,
        }
        cx.notify();
    });
}
