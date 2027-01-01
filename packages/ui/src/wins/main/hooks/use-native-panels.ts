import { useRef, useState, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererWindow } from "@/common/lib/window";
import { useSettings } from "@/common/store/settings";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { NeteaseSettings } from "@/common/netease/models";
import { radioLyrics } from "@/wins/main/lib/radio-lyrics";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useListenable } from "@/common/hooks/use-listenable";
import { nativeWindows } from "@/common/utils/native-windows";
import { NeteaseServicesWiki } from "@/common/netease/services";
import { nativeBindings } from "@/wins/main/lib/native-bindings";
import { openPlayerQueue } from "@/common/lib/open-play-list-display";
import { RendererShortcutConstants } from "@/common/constants/shortcut";
import { toggleDesktopLyrics } from "@/common/hooks/use-desktop-lyrics";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";

import { useShortcutActions } from "./use-shortcut-actions";

type Meta = MessageData<"bus_deliver_track_meta">;
type Message = MessageData<"message_deliver_native_panel">;
type State = Extract<Message, { type: "state" }>;
type Packet = NormalEventMaps["event_native_panel_data"];
const initial: State = { type: "state", mini: 0, tray: 0, lyric: 0 };
const send = (data: Packet) => RendererIPC.NormalChannel.send("event_native_panel_data", data);
const warn = (error: unknown) => Log.warn("native-windows", error);
function colorSetting() {
  const color = localStorage.getItem("lyricWindowColor");
  return color && /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : null;
}

export function useNativePanels() {
  const { shortcuts, preference, performance } = useSettings();
  const actions = useLatestRef(useShortcutActions());
  const nativeLyrics = useLatestRef(nativeWindows(preference).lyric);
  const spotlight = useLatestRef(preference.nativeSpotlight !== false);
  const snapshot = useRef<Meta | undefined>(undefined);
  const panels = useRef(initial);
  const [state, setState] = useState(initial);
  const [meta, setMeta] = useState<Meta>();
  const sync = useCallback((next: Meta) => {
    snapshot.current = next;
    if (panels.current.mini || panels.current.lyric) setMeta(next);
  }, []);
  useEffect(
    () =>
      RendererIPC.MessageChannel.listen("message_deliver_native_panel", "process", (msg) => {
        if (msg.type === "state") {
          panels.current = msg;
          setState(msg);
          setMeta(msg.mini || msg.lyric ? snapshot.current : undefined);
          return;
        }
        if (msg.type === "action") {
          if (msg.action === "RestoreLyrics") {
            if (!RendererWindow.lyric.opened)
              void RendererWindow.lyric.reactReadyAwait().catch(warn);
          } else if (msg.action === "Queue") void openPlayerQueue(spotlight.current).catch(warn);
          else void toggleDesktopLyrics(nativeLyrics.current, !!panels.current.lyric).catch(warn);
          return;
        }
        if (msg.type === "shortcut") {
          const key = RendererShortcutConstants.actions[msg.index];
          if (key && !(key === "prevTrack" && snapshot.current?.mode === "fm"))
            actions.current[key]();
          return;
        }
        if (msg.type === "font") {
          localStorage.setItem("lyricWindowFontSize", String(msg.size));
          return;
        }
        if (msg.type === "color") {
          if (msg.value === null) localStorage.removeItem("lyricWindowColor");
          else
            localStorage.setItem(
              "lyricWindowColor",
              "#" + msg.value.toString(16).padStart(6, "0").toUpperCase()
            );
          return;
        }
        const player = RendererPlayerHandle.player;
        if (player.current.track?.id !== msg.trackID) return;
        if (msg.type === "jump") {
          if (player.audio.progress.trackID !== msg.trackID) return;
          player.audio.seekExact(msg.timeMS / 1000);
          if (player.paused) player.audio.play();
        } else if (msg.action === "Roman" || msg.action === "Translation") {
          RendererIPCMessageBus.playerAction.dispatch(
            msg.action === "Roman" ? "toggle-lyric-version-rm" : "toggle-lyric-version-tl"
          );
        } else if (msg.action === "ToggleComments" && RendererWindow.comment.opened) {
          RendererWindow.comment.close();
        } else {
          void RendererWindow.comment
            .reactReadyAwait()
            .then(() => {
              if (player.current.track?.id === msg.trackID)
                RendererIPCMessageBus.comment.deliver({ id: msg.trackID, type: "track" });
            })
            .catch(warn);
        }
      }),
    [actions, spotlight, nativeLyrics]
  );

  const wave = preference.useWaveMiniPlayerProgress;
  const currentOnly = preference.nativeLyricCurrentOnly === true;
  const showLockedInfo = preference.nativeLyricInfoWhenLocked !== false;
  useEffect(() => {
    if (!state.mini && !state.lyric && !state.tray) return;
    const settings = {
      bindings: nativeBindings(shortcuts),
      wave,
      fluid: performance.usePlayerFluid,
      speed: NeteaseSettings.fluidSpeedMultiplier(performance.playerFluidSpeed),
      show_locked_info: showLockedInfo,
      current_only: currentOnly,
      font_size: Math.max(
        14,
        Math.min(72, Math.round(Number(localStorage.getItem("lyricWindowFontSize")) || 16))
      ),
      color: colorSetting()
    };
    for (const panel of ["mini", "tray", "lyric"] as const) {
      if (state[panel]) send({ panel, session: state[panel], data: { Settings: settings } });
    }
  }, [
    state,
    shortcuts,
    wave,
    showLockedInfo,
    currentOnly,
    performance.usePlayerFluid,
    performance.playerFluidSpeed
  ]);

  const trackID = meta?.track?.id;
  const { lyric, rmActive, tlActive, noteActive } = meta ?? {};
  const languages = meta?.tlLanguages?.join(",");
  useEffect(() => {
    if (!state.lyric || !trackID) return;
    send({
      panel: "lyric",
      session: state.lyric,
      trackID,
      data: {
        Lyrics: {
          ...radioLyrics(lyric, !!rmActive, !!noteActive, !!tlActive, languages?.split(",")),
          versions: {
            roman: !!rmActive,
            translated: !!tlActive,
            has_roman: !!lyric?.rmExisted,
            has_translation: !!lyric?.tlExisted
          }
        }
      }
    });
  }, [state.lyric, trackID, lyric, rmActive, tlActive, noteActive, languages]);

  const [style, setStyle] = useState<{ id: number; tag: string }>();
  const showTag = preference.useMiniPlayerTrackStyleTag;
  useEffect(() => {
    if (!state.mini || !trackID || !showTag) return;
    const controller = new AbortController();
    void NeteaseServicesWiki.id(trackID, controller.signal)
      .then((wiki) => {
        if (controller.signal.aborted) return;
        const tags = wiki?.styleNames?.[0]?.split("-") ?? [];
        setStyle({ id: trackID, tag: tags[1] ?? tags[0] ?? "" });
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(e);
      });
    return () => controller.abort();
  }, [state.mini, trackID, showTag]);
  const tag = showTag && style && style.id === trackID ? style.tag : "";
  const lyrics = useListenable(RendererWindow.lyric, !state.mini).isShow || !!state.lyric;
  const comments = useListenable(RendererWindow.comment, !state.mini).opened;
  const queue =
    useListenable(RendererWindow.display, !state.mini).opened &&
    preference.nativeSpotlight === false;
  const fm = meta?.mode === "fm";
  useEffect(() => {
    if (!state.mini) return;
    send({
      panel: "mini",
      session: state.mini,
      trackID,
      data: { Mini: { fm, tag, comments, queue, lyrics } }
    });
  }, [state.mini, trackID, tag, comments, lyrics, queue, fm]);
  return sync;
}
