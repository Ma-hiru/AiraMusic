import { Log } from "@/lib/log";
import { MainIPC } from "@mahiru/ipc/main";
import { MainRuntime } from "@/lib/runtime";
import { MainWindowManager } from "@/lib/window-manager";
import type { MessageData } from "@mahiru/ipc/types";
import type { IPCTransportNotifyData } from "@mahiru/ui-native";

import { nativeTheme } from "./theme";
import { nativeTrack, nativeLyrics } from "./player";
import { handleRadio, connectRadio, disconnectRadio } from "./radio";
import { handlePanel, connectPanels, disconnectPanels } from "./panels";
import { send, showNativeOSD, syncSpotlight, syncAutoPopups } from "./driver";
import { connectNotifications, disconnectNotifications } from "./notifications";

export { panelVisible } from "./panels";

let currentID: number | undefined;
// 只保留插播所需的来源，避免主进程长驻完整的曲目对象和权限信息。
const sources = new Map<number, { sourceID: number; sourceName: NeteaseTrackRecordSourceType }>();
const player = (data: MessageData<"bus_dispatch_player_action">) =>
  MainIPC.MessageChannel.commit({
    type: "bus_dispatch_player_action",
    sender: "process",
    receiver: "main",
    data
  });
const playlist = (data: MessageData<"bus_dispatch_playlist_action">) =>
  MainIPC.MessageChannel.commit({
    type: "bus_dispatch_playlist_action",
    sender: "process",
    receiver: "main",
    data
  });

export async function handleUINativeNotify(data: IPCTransportNotifyData) {
  if ("Panel" in data) return handlePanel(data.Panel, currentID);
  if ("Radio" in data) return handleRadio(data.Radio, currentID);
  if ("Player" in data) {
    const action = data.Player;
    if (typeof action === "string")
      return player(
        (
          {
            Previous: "previous",
            Toggle: "play-toggle",
            Next: "next",
            Shuffle: "shuffle-toggle",
            CycleRepeat: "repeat-cycle"
          } as const
        )[action]
      );
    if ("Heart" in action) {
      if (Number(action.Heart) === currentID)
        player({ type: "island-track", kind: "heart", trackID: currentID! });
    } else if ("Seek" in action) {
      if (Number(action.Seek.track_id) === currentID)
        player({ type: "seek", percent: action.Seek.percent, trackID: currentID! });
    } else if ("Play" in action) {
      playlist({ type: "playTrack", native: true, trackID: Number(action.Play) });
    } else {
      const record = sources.get(Number(action.PlayNext));
      if (record)
        playlist({
          type: "addToPlaylistNext",
          native: true,
          sourceType: record.sourceName,
          sourceID: record.sourceID,
          trackID: Number(action.PlayNext)
        });
    }
    return;
  }
  const detail = data.Detail;
  const { id, kind } =
    "Cover" in detail
      ? { kind: "cover" as const, id: detail.Cover }
      : "Artist" in detail
        ? { kind: "artist" as const, id: detail.Artist }
        : { kind: "album" as const, id: detail.Album };
  // stdio 保留 i64 精度，进入 Electron 的 number 协议之前再收窄。
  if (id > 0n && id <= BigInt(Number.MAX_SAFE_INTEGER))
    player({ type: "spotlight-detail", kind, id: Number(id) });
}

let unsubscribe: undefined | (() => void);

function publishAvailability(available: boolean) {
  MainIPC.MessageChannel.commitAll({
    sender: "process",
    type: "message_deliver_ui_native_available",
    data: available
  });
}

export function disconnectUINativeIPCSync(exiting = false) {
  disconnectRadio(exiting);
  disconnectPanels(exiting);
  if (!unsubscribe) return;
  unsubscribe();
  unsubscribe = undefined;
  disconnectNotifications();
  publishAvailability(false);
}

export function registerUINativeIPCSync(onNotifyChange: (active: boolean) => void) {
  unsubscribe?.();
  connectPanels((data) => {
    const msg = { sender: "process", type: "message_deliver_native_panel", data } as const;
    if (data.type === "state") MainIPC.MessageChannel.commitAll(msg);
    else MainIPC.MessageChannel.commit({ ...msg, receiver: "main" });
  });
  connectRadio((data) =>
    MainIPC.MessageChannel.commit({
      sender: "process",
      receiver: "main",
      type: "message_deliver_native_radio",
      data
    })
  );
  // 先确定引导记录使用的存储，再同步可能触发开窗的偏好和播放快照。
  send({ Global: { AppMode: { is_dev: MainRuntime.isDev } } });
  syncAutoPopups();
  syncSpotlight();
  connectNotifications((enabled) => {
    onNotifyChange(enabled);
    send({ Global: { Notifications: enabled } });
  });
  let lastLyrics = "";
  let previousMode = "";
  let lastSequence = 0;
  let senderId = "";
  let version = -1;
  // 历史和队列原本只投递给 display。旁听同一次转发，不让主窗口为原生端再序列化整份歌单。
  const removeForward = MainIPC.MessageChannel.addForwardChecker((sender, message) => {
    if (MainWindowManager.getId(sender) !== "main") return true;
    try {
      if (message.type === "bus_deliver_play_list") {
        const data = message.data as MessageData<"bus_deliver_play_list">;
        if (senderId === data.senderId && lastSequence >= data.sequence) return true;
        if (senderId !== data.senderId || version !== data.version) {
          const tracks = data.list.map((t) => nativeTrack(t.detail));
          sources.clear();
          for (const { id, sourceID, sourceName } of data.list)
            sources.set(id, { sourceID, sourceName });
          send({
            Global: {
              Queue: {
                tracks,
                position: data.position,
                revision: data.senderId + ":" + data.version
              }
            }
          });
        } else send({ Global: { Position: data.position } });
        version = data.version;
        senderId = data.senderId;
        lastSequence = data.sequence;
      } else if (message.type === "bus_deliver_play_list_position") {
        const data = message.data as MessageData<"bus_deliver_play_list_position">;
        if (
          senderId === data.senderId &&
          version === data.version &&
          lastSequence < data.sequence
        ) {
          lastSequence = data.sequence;
          send({ Global: { Position: data.position } });
        }
      } else if (message.type === "bus_deliver_history") {
        const { list } = message.data as MessageData<"bus_deliver_history">;
        send({ Global: { Recent: list.slice(0, 4).map((t) => nativeTrack(t.detail)) } });
      }
    } catch (error) {
      Log.warn("ui-native", error);
    }
    return true;
  });
  const removeAvailability = MainIPC.MessageChannel.listen(
    "bus_deliver_play_list_availability",
    (data) => {
      if (
        senderId !== data.senderId ||
        version !== data.version ||
        !Array.isArray(data.playable) ||
        !Array.isArray(data.liked) ||
        data.liked.length !== data.playable.length
      )
        return;
      send({
        Global: {
          Availability: {
            revision: senderId + ":" + version,
            playable: data.playable,
            liked: data.liked
          }
        }
      });
    }
  );
  const removeTheme = MainIPC.MessageChannel.listen("bus_deliver_theme", ({ theme }) => {
    send({ Global: { Theme: nativeTheme(theme) } });
  });
  const removeMeta = MainIPC.MessageChannel.listen("bus_deliver_track_meta", (data) => {
    const track = data.track?.detail;
    if (currentID !== track?.id) lastLyrics = "";
    currentID = track?.id;
    if (!track) {
      send({ Global: "Clear" });
      previousMode = "";
      return;
    }
    send({ Global: { Track: nativeTrack(track) } });
    send({
      Global: {
        Playback: {
          shuffle: !!data.shuffle,
          repeat: data.repeat,
          mode_enabled: data.mode === "normal",
          playing: data.status === "playing",
          liked: !!data.liked,
          like_enabled: !!data.likeEnabled,
          next_id: data.nextTrackID ? BigInt(data.nextTrackID) : null
        }
      }
    });
    const lines = nativeLyrics(data.lyric);
    const signature = JSON.stringify(lines);
    if (signature !== lastLyrics) {
      lastLyrics = signature;
      send({ Global: { Lyrics: { track_id: BigInt(track.id), lines } } });
    }
    const mode = data.shuffle ? "shuffle" : data.repeat;
    if (previousMode && mode !== previousMode)
      showNativeOSD({
        icon: data.shuffle ? "Shuffle" : "Repeat",
        text: { shuffle: "随机播放", all: "列表循环", one: "单曲循环", off: "顺序播放" }[mode]
      });
    previousMode = mode;
  });
  const removeProgress = MainIPC.MessageChannel.listen("bus_deliver_track_progress", (data) => {
    if (
      !currentID ||
      data.trackID !== currentID ||
      !Number.isFinite(data.duration) ||
      !Number.isFinite(data.currentTime)
    )
      return;
    send({
      Global: {
        Progress: {
          track_id: BigInt(currentID),
          duration: Math.max(0, data.duration),
          seconds: Math.max(0, data.currentTime),
          buffered: Number.isFinite(data.buffered) ? Math.max(0, data.buffered) : 0,
          immediate: !!data.immediate
        }
      }
    });
  });
  // 每轮连接独占一组订阅。既要撤销消息监听，也要清理队列旁路与曲目引用，
  // 否则崩溃后仍会转换整张歌单，重新连接时还会重复转发进度。
  unsubscribe = () => {
    removeForward();
    removeAvailability();
    removeTheme();
    removeMeta();
    removeProgress();
    currentID = undefined;
    sources.clear();
  };
  publishAvailability(true);
  // 可选服务可能晚于 renderer 启动，主动补齐首帧快照。
  player("update");
}
