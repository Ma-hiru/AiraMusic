import { Log } from "@/lib/log";
import { MainIPC } from "@mahiru/ipc/main";
import { MainNativeAddon } from "@/lib/native-addon";
import { MainWindowManager } from "@/lib/window-manager";
import { loadNowPlayingCover } from "@/lib/now-playing-cover";
import type { MessageData, NormalEventArgs } from "@mahiru/ipc/types";
import type { IslandTrack, DarwinNativeAddon, IslandActionHandler } from "@mahiru/native";

type TrackSnapshot = IslandTrack & { cover: Undefinable<string> };
type TrackProgress = MessageData<"bus_deliver_track_progress">;
type IslandConfig = NormalEventArgs<"event_dynamic_island">;

/** 只把播放器状态与命令接到原生面板。窗口、悬停和动画都由 AppKit 管理。 */
export class MainDynamicIsland {
  private static config: IslandConfig = {
    enabled: false,
    preferBuiltIn: true,
    trackNotification: true
  };
  private static native: Undefinable<DarwinNativeAddon>;
  private static unsubscribe: Array<() => void> = [];
  private static track: Nullable<TrackSnapshot> = null;
  private static progress: Undefinable<TrackProgress>;
  private static shown: Nullable<TrackSnapshot> = null;
  private static panelRevision = 0;
  private static coverRevision = 0;

  static register() {
    if (process.platform !== "darwin" || this.unsubscribe.length) return;
    this.unsubscribe = [
      MainIPC.MessageChannel.listen("bus_deliver_track_meta", (meta) => {
        const { mode, track, status } = meta;
        this.track =
          track && status !== "idle" && status !== "error"
            ? {
                trackId: track.id,
                title: track.name,
                album: track.detail?.al?.id > 0 ? track.detail.al.name : undefined,
                artists:
                  track.detail?.ar
                    ?.filter(({ id }) => id > 0)
                    .map(({ id, name }) => ({ id, name })) ?? [],
                cover: track.detail?.al?.picUrl || undefined,
                coverEnabled: Boolean(track.detail?.al?.picUrl),
                playing: status === "playing",
                shuffle: meta.shuffle ?? false,
                repeat: meta.repeat ?? "off",
                liked: meta.liked ?? false,
                likeEnabled: meta.likeEnabled ?? false,
                shuffleEnabled: mode === "normal",
                previousEnabled: mode !== "fm"
              }
            : null;
        this.syncTrack();
      }),
      MainIPC.MessageChannel.listen("bus_deliver_track_progress", (progress) => {
        this.progress = progress;
        this.syncProgress();
      })
    ];
    if (this.config.enabled) this.start();
  }

  static configure(config: IslandConfig) {
    const previous = this.config;
    this.config = config;
    if (!this.unsubscribe.length) return;
    if (!config.enabled) {
      if (previous.enabled) this.stop();
      return;
    }
    if (!this.native) {
      this.start();
      return;
    }
    if (config.preferBuiltIn !== previous.preferBuiltIn) {
      this.native.setDynamicIslandPreferBuiltIn(config.preferBuiltIn);
    }
    if (config.trackNotification !== previous.trackNotification) {
      this.native.setDynamicIslandTrackNotification?.(config.trackNotification);
    }
  }

  static setChorus(trackId: number, points: number[]) {
    if (trackId !== this.shown?.trackId) return;
    this.native?.setDynamicIslandChorus(
      trackId,
      points.filter((point) => Number.isFinite(point) && point >= 0 && point <= 100).slice(0, 64)
    );
  }

  static dispose() {
    for (const unlisten of this.unsubscribe) unlisten();
    this.unsubscribe = [];
    this.track = null;
    this.progress = undefined;
    this.stop();
  }

  private static start() {
    const native = MainNativeAddon.darwin;
    if (!native?.setDynamicIslandPreferBuiltIn || this.native) return;
    try {
      const revision = ++this.panelRevision;
      native.createDynamicIsland((error, action) => {
        if (revision === this.panelRevision) this.onAction(error, action);
      });
      this.native = native;
      native.setDynamicIslandPreferBuiltIn(this.config.preferBuiltIn);
      native.setDynamicIslandTrackNotification?.(this.config.trackNotification);
      this.syncTrack();
    } catch (error) {
      Log.warn("dynamic-island", "failed to create the panel", error);
    }
  }

  private static stop() {
    const native = this.native;
    this.native = undefined;
    this.shown = null;
    ++this.panelRevision;
    ++this.coverRevision;
    try {
      native?.destroyDynamicIsland();
    } catch (error) {
      Log.warn("dynamic-island", "failed to close the panel", error);
    }
  }

  private static syncTrack() {
    const { shown, track, native } = this;
    if (!native) return;

    const trackChanged = track?.trackId !== shown?.trackId;
    const metadataChanged =
      trackChanged ||
      (track &&
        shown &&
        (track.title !== shown.title ||
          track.album !== shown.album ||
          track.artists.length !== shown.artists.length ||
          track.artists.some(
            ({ id, name }, i) => id !== shown.artists[i]?.id || name !== shown.artists[i]?.name
          ) ||
          track.playing !== shown.playing ||
          track.liked !== shown.liked ||
          track.likeEnabled !== shown.likeEnabled ||
          track.coverEnabled !== shown.coverEnabled ||
          track.repeat !== shown.repeat ||
          track.shuffle !== shown.shuffle ||
          track.shuffleEnabled !== shown.shuffleEnabled ||
          track.previousEnabled !== shown.previousEnabled));
    if (metadataChanged) {
      try {
        native.setDynamicIslandTrack(track);
      } catch (error) {
        Log.warn("dynamic-island", "failed to sync track", error);
        return;
      }
    }
    // 保留最后一次提交成功的快照，让下次相同的播放器事件可以重试失败的原生更新。
    this.shown = track;

    if (trackChanged || track?.cover !== shown?.cover) {
      const revision = ++this.coverRevision;
      if (track && !trackChanged) native.setDynamicIslandArtwork(track.trackId, null);
      if (track?.cover) void this.applyCover(track.trackId, track.cover, revision);
    }
    if (track && trackChanged) this.syncProgress();
  }

  private static async applyCover(trackId: number, url: string, revision: number) {
    try {
      const image = await loadNowPlayingCover(url);
      // 换歌、换封面或关岛会作废旧请求。快进不影响同一首歌的图片更新。
      if (revision === this.coverRevision && image) {
        this.native?.setDynamicIslandArtwork(trackId, image.toPNG());
      }
    } catch (error) {
      Log.debug("dynamic-island", "failed to apply artwork", error);
    }
  }

  private static syncProgress() {
    const progress = this.progress;
    // meta 和 progress 独立到达，旧音频的进度不能盖住新歌。先到的同曲进度会在换歌时补上。
    if (progress?.trackID === undefined || progress.trackID !== this.shown?.trackId) return;
    this.native?.setDynamicIslandProgress(
      progress.trackID,
      progress.currentTime,
      progress.duration,
      progress.buffered
    );
  }

  private static readonly onAction: IslandActionHandler = (error, action) => {
    if (error) {
      Log.warn("dynamic-island", "native action failed", error);
      return;
    }
    if (!this.native || action.trackId !== this.shown?.trackId) return;
    let data: MessageData<"bus_dispatch_player_action">;
    switch (action.kind) {
      case "open":
        if (!MainWindowManager.checkAndShow("main")) return;
        data = "open-now-playing";
        break;
      case "seek":
        if (
          action.percent === undefined ||
          !Number.isFinite(action.percent) ||
          action.percent < 0 ||
          action.percent > 100
        )
          return;
        data = { type: "seek", trackID: action.trackId, percent: action.percent };
        break;
      case "play-toggle":
      case "previous":
      case "next":
      case "repeat-cycle":
      case "shuffle-toggle":
        data = action.kind;
        break;
      case "artist": {
        const artistId = action.artistId;
        if (artistId === undefined || !Number.isSafeInteger(artistId) || artistId <= 0) return;
        // 落入同一个携带曲目 ID 的动作。渲染层再次确认选择的歌手仍属于当前曲目。
        data = {
          type: "island-track",
          kind: action.kind,
          trackID: action.trackId,
          artistID: artistId
        };
        break;
      }
      case "album":
      case "cover":
      case "heart":
      case "queue":
      case "comments":
      case "request-chorus":
        data = { type: "island-track", kind: action.kind, trackID: action.trackId };
        break;
      default:
        return;
    }
    MainIPC.MessageChannel.commit({
      type: "bus_dispatch_player_action",
      sender: "process",
      receiver: "main",
      data
    });
  };
}
