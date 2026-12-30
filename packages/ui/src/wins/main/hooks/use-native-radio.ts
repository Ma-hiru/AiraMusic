import { useRef, useState, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererFormat } from "@/common/lib/format";
import { RendererWindow } from "@/common/lib/window";
import { useSettings } from "@/common/store/settings";
import { CommentSort, CommentType } from "@/common/enum";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { radioLyrics } from "@/wins/main/lib/radio-lyrics";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { nativeBindings } from "@/wins/main/lib/native-bindings";
import { RendererShortcutConstants } from "@/common/constants/shortcut";
import { NeteaseTrack, NeteaseSettings } from "@/common/netease/models";
import { NeteaseAPITrack, NeteaseAPIComment } from "@/common/netease/api";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";

import { useShortcutActions } from "./use-shortcut-actions";

type Meta = MessageData<"bus_deliver_track_meta">;
type State = Extract<MessageData<"message_deliver_native_radio">, { type: "state" }>;
type Packet = NormalEventMaps["event_native_radio_data"];
function send(session: number, trackID: number | undefined, data: Packet["data"]) {
  RendererIPC.NormalChannel.send("event_native_radio_data", { session, trackID, data });
}

export function useNativeRadio() {
  const { shortcuts, performance } = useSettings();
  const actions = useLatestRef(useShortcutActions());
  const snapshot = useRef<Meta | undefined>(undefined);
  const visible = useRef(false);
  const [state, setState] = useState<State>();
  const [meta, setMeta] = useState<Meta>();
  const sync = useCallback((next: Meta) => {
    snapshot.current = next;
    if (visible.current) setMeta(next);
  }, []);
  useEffect(
    () =>
      RendererIPC.MessageChannel.listen("message_deliver_native_radio", "process", (msg) => {
        if (msg.type === "state") {
          visible.current = !!msg.session;
          setState(msg.session ? msg : undefined);
          setMeta(msg.session ? snapshot.current : undefined);
          return;
        }
        if (!visible.current) return;
        if (msg.type === "shortcut") {
          const key = RendererShortcutConstants.actions[msg.index];
          if (key && !(key === "prevTrack" && snapshot.current?.mode === "fm"))
            actions.current[key]();
          return;
        }
        const player = RendererPlayerHandle.player;
        if (player.current.track?.id !== msg.trackID) return;
        if (msg.type === "jump") {
          if (player.audio.progress.trackID !== msg.trackID) return;
          // 普通 currentTime 设置会取整。与主播放页共用精确定位，保留逐词时间。
          player.audio.seekExact(msg.timeMS / 1000);
          if (player.paused) player.audio.play();
        } else if (msg.action === "comments") {
          void RendererWindow.comment
            .reactReadyAwait()
            .then(() => {
              if (player.current.track?.id === msg.trackID)
                RendererIPCMessageBus.comment.deliver({ id: msg.trackID, type: "track" });
            })
            .catch((err) => Log.warn("native-radio", err));
        } else if (msg.action === "dislike" && snapshot.current?.mode === "fm") {
          RendererIPCMessageBus.playlistAction.dispatch({
            type: "fmModeDislike",
            trackID: msg.trackID
          });
        } else if (msg.action === "endIntelligence" && snapshot.current?.mode === "intelligence") {
          RendererIPCMessageBus.playlistAction.dispatch({ type: "intelligenceMode", value: false });
        }
      }),
    [actions]
  );

  const session = state?.session;
  const track = meta?.track?.detail;
  const id = track?.id;
  useEffect(() => {
    if (!session) return;
    const bindings = nativeBindings(shortcuts);
    send(session, undefined, {
      Settings: {
        bindings,
        fluid: performance.usePlayerFluid,
        speed: NeteaseSettings.fluidSpeedMultiplier(performance.playerFluidSpeed)
      }
    });
  }, [session, shortcuts, performance.playerFluidSpeed, performance.usePlayerFluid]);
  const mode = meta?.mode;
  const loading = meta?.status === "loading";
  const quality = meta?.quality;
  useEffect(() => {
    if (!session || !track || !mode) return;
    const model = NeteaseTrack.fromObject(track);
    const { sub, main } = model.splitTitle();
    send(session, track.id, {
      Meta: {
        title: main,
        subtitle: model.translate || model.aliaName || sub,
        mode,
        loading,
        quality: RendererFormat.quality(quality) ?? ""
      }
    });
  }, [session, track, loading, mode, quality]);

  const { lyric, rmActive, tlActive, noteActive } = meta ?? {};
  const languages = meta?.tlLanguages?.join(",");
  useEffect(() => {
    if (!session || !id) return;
    send(session, id, {
      Lyrics: radioLyrics(lyric, !!rmActive, !!noteActive, !!tlActive, languages?.split(","))
    });
  }, [session, id, lyric, rmActive, tlActive, noteActive, languages]);

  const liked = meta?.liked;
  useEffect(() => {
    if (!session || !id) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void NeteaseAPITrack.redCount(id)
        .then((r) => {
          if (!cancelled) send(session, id, { Likes: RendererFormat.count(r.data.count) });
        })
        .catch(() => {
          /* 数量不可用时仍保留红心 */
        });
    }, 220);
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [session, id, liked]);

  useEffect(() => {
    if (!state?.expanded || !id) return;
    const { session, revision } = state;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void NeteaseAPIComment.get(
        {
          id,
          type: CommentType.Song,
          sortType: CommentSort.Hot,
          pageNo: 1,
          pageSize: 5,
          cache: true
        },
        controller.signal
      )
        .then((r) => {
          if (controller.signal.aborted) return;
          const items = (r.data?.comments ?? []).slice(0, 5).map((c) => ({
            content: c.content,
            author: c.user.nickname,
            caption: [c.ipLocation?.location, RendererFormat.time(c.time)]
              .filter(Boolean)
              .join(" · ")
          }));
          send(session, id, { Comments: { items, revision, failed: false } });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            send(session, id, { Comments: { items: [], revision, failed: true } });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [state, id]);
  return sync;
}
