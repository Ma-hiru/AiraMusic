import { Listenable } from "@/common/utils/listenable";
import { userStoreSnapshot } from "@/common/store/user";
import AppToast from "@/common/components/display/toast";
import type { MessageData, ShortcutAction } from "@mahiru/ipc/types";
import type { QueueItem, PlayerCommand } from "@mahiru/player/browser";

import RendererTheme from "./ui";
import { MONET_ACCENT_TONE } from "./monet";
import { getRendererPlayer } from "./core_rust";

export class PlayerView<T> extends Listenable {
  data?: T;

  constructor(private readonly read: () => T) {
    super("PlayerView");
    this.setUpdateMode("microtask");
    this.data = read();
  }

  refresh() {
    this.data = this.read();
    this.executeListeners();
  }
}

/**
 * 窗口复用现有组件的显示数据结构。所有字段由本窗口的 WS 快照投影，
 * 各视图按需初始化，进度和歌单历史分别更新。
 */
export class RendererPlayerView {
  private static metaView?: PlayerView<MessageData<"bus_deliver_track_meta">>;
  private static progressView?: PlayerView<MessageData<"bus_deliver_track_progress">>;
  private static historyView?: PlayerView<MessageData<"bus_deliver_history">>;
  private static themeView?: PlayerView<MessageData<"bus_deliver_theme">>;

  static get trackMeta() {
    if (this.metaView) return this.metaView;
    const player = getRendererPlayer();
    const view = new PlayerView<MessageData<"bus_deliver_track_meta">>(() => ({
      playlistMarkId: player.playlist.mark_id,
      track: player.current.track,
      lyric: player.current.lyric,
      repeat: player.playlist.repeat,
      shuffle: player.playlist.shuffle,
      rmActive: player.current.rmActive,
      tlActive: player.current.tlActive,
      tlLanguages: player.activeTranslationLanguages,
      noteActive: player.current.noteActive,
      quality: player.current.audio?.quality,
      status: player.statusText,
      mode: player.mode
    }));
    player.addListener(() => view.refresh());
    return (this.metaView = view);
  }

  static get progress() {
    if (this.progressView) return this.progressView;
    const { audio } = getRendererPlayer();
    let immediate = false;
    const view = new PlayerView<MessageData<"bus_deliver_track_progress">>(() => ({
      ...audio.progress,
      currentTime: audio.currentTime,
      immediate
    }));
    const events = ["timeupdate", "volumechange", "loadstart", "seeked"];
    for (const name of events) {
      audio.addEventListener(name, () => {
        // seeked 与 timeupdate 在同一条 WS 消息里触发，把强制同步标记保留到下一批事件。
        immediate ||= name === "loadstart" || name === "seeked";
        view.refresh();
        queueMicrotask(() => {
          immediate = false;
        });
      });
    }
    return (this.progressView = view);
  }

  static get history() {
    if (this.historyView) return this.historyView;
    const { history } = getRendererPlayer();
    const view = new PlayerView<MessageData<"bus_deliver_history">>(() => ({ list: history.list }));
    history.addListener(() => view.refresh());
    return (this.historyView = view);
  }

  static get theme() {
    if (this.themeView) return this.themeView;
    const player = getRendererPlayer();
    const view = new PlayerView<MessageData<"bus_deliver_theme">>(() => {
      const colors = player.colors;
      return {
        backgroundCover: player.current.track?.detail.al.picUrl || undefined,
        theme: {
          mainColor:
            colors?.palettes.accent?.fill ??
            colors?.palettes.primary[MONET_ACCENT_TONE] ??
            RendererTheme.themeDefault.main,
          themeColors: colors?.coverColors ?? [],
          palette: colors?.palettes
        }
      };
    });
    let colors = player.colors;
    player.addListener(() => {
      if (
        colors !== player.colors ||
        view.data?.backgroundCover !== (player.current.track?.detail.al.picUrl || undefined)
      ) {
        colors = player.colors;
        view.refresh();
      }
    });
    return (this.themeView = view);
  }
}

function showActionError(error: unknown) {
  AppToast.show({ type: "error", text: error instanceof Error ? error.message : "播放操作失败" });
}

export function playerAction(action: MessageData<"bus_dispatch_player_action">) {
  const player = getRendererPlayer();
  if (typeof action !== "string") {
    if (action.type === "repeat") player.playlist.repeat = action.mode;
    else if (
      player.audio.progress.trackID === action.trackID &&
      Number.isFinite(action.percent) &&
      action.percent >= 0 &&
      action.percent <= 100
    ) {
      player.audio.currentTime = `${action.percent}%`;
    }
    return;
  }
  switch (action) {
    case "play":
    case "pause":
    case "next":
    case "previous":
      void player.command({ type: action }).catch(showActionError);
      return;
    case "play-toggle":
      player.audio.toggle();
      return;
    case "repeat-cycle":
      void player.command({ type: "repeatCycle" }).catch(showActionError);
      return;
    case "shuffle-toggle":
      void player.command({ type: "shuffleToggle" }).catch(showActionError);
      return;
    case "toggle-lyric-version-rm":
      player.toggleLyric("rm");
      return;
    case "toggle-lyric-version-tl":
      player.toggleLyric("tl");
      return;
    case "update":
      player.start();
  }
}

export async function runPlaylistAction(action: MessageData<"bus_dispatch_playlist_action">) {
  const player = getRendererPlayer();
  const send = (command: PlayerCommand) => player.command(command);
  const entry = (
    trackId: number,
    kind: QueueItem["origin"]["kind"] = "other",
    sourceId = 0
  ): QueueItem => ({
    trackId,
    origin: { kind, sourceId: sourceId || null }
  });
  switch (action.type) {
    case "playTrack":
      if (player.current.track?.id === action.trackID) await send({ type: "play" });
      else if (player.playlist.locate(action.trackID) >= 0)
        await send({ type: "queueSelect", trackId: action.trackID });
      else
        await send({
          type: "queueAdd",
          entry: entry(action.trackID),
          position: "next",
          play: true
        });
      return;
    case "replacePlaylistAndPlay": {
      const { allIDs, markId, trackID, sourceID, trackIdx, sourceType } = action;
      const selected = allIDs.includes(trackID) ? trackID : (allIDs[trackIdx] ?? allIDs[0]);
      if (!selected) throw new Error("找不到可播放的歌曲");
      const current = player.snapshot?.queue;
      if (
        current?.markId === markId &&
        current?.entries.length === allIDs.length &&
        current.entries.every(
          (item, index) =>
            item.trackId === allIDs[index] &&
            item.origin.kind === sourceType &&
            (item.origin.sourceId ?? 0) === sourceID
        )
      ) {
        await send({ type: "queueSelect", trackId: selected });
      } else {
        await send({
          type: "queueReplace",
          entries: allIDs.map((id) => entry(id, sourceType, sourceID)),
          markId,
          trackId: selected
        });
      }
      return;
    }
    case "addListToPlaylistEnd":
      await send({
        type: "queueAddList",
        entries: action.allIDs.map((id) => entry(id, action.sourceType, action.sourceID))
      });
      return;
    case "addToPlaylistNext":
    case "addToPlaylistLast":
      await send({
        type: "queueAdd",
        entry: entry(action.trackID, action.sourceType, action.sourceID),
        position: action.type === "addToPlaylistNext" ? "next" : "end"
      });
      return;
    case "repeatMode":
      await send({ type: "repeat", mode: action.value });
      return;
    case "shuffleMode":
      await send({ type: "shuffle", enabled: action.value });
      return;
    case "fmModeDislike":
      await send({ type: "fmDislike" });
      return;
    case "intelligenceMode":
      await send({
        type: "mode",
        mode: action.value ? "intelligence" : "normal",
        playlistId: userStoreSnapshot()._user?.likedPlaylist.id
      });
      return;
    case "lyricJump":
      player.audio.seek(action.timeMS / 1000, true);
  }
}

export function playlistAction(action: MessageData<"bus_dispatch_playlist_action">) {
  void runPlaylistAction(action).catch(showActionError);
}

const playbackShortcuts = {
  playToggle: { type: "toggle" },
  prevTrack: { type: "previous" },
  nextTrack: { type: "next" },
  volumeUp: { type: "volumeStep", delta: 0.1 },
  volumeDown: { type: "volumeStep", delta: -0.1 },
  muteToggle: { type: "muteToggle" }
} satisfies Record<Exclude<ShortcutAction, "playModalToggle">, PlayerCommand>;

export function playbackShortcut(action: keyof typeof playbackShortcuts) {
  void getRendererPlayer().command(playbackShortcuts[action]).catch(showActionError);
}
