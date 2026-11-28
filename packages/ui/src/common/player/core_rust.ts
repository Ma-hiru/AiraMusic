import { Log } from "@/common/lib/log";
import { RendererCache } from "@/common/lib/cache";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererRuntime } from "@/common/lib/runtime";
import { Listenable } from "@/common/utils/listenable";
import { userStoreSnapshot } from "@/common/store/user";
import { settingsStoreSnapshot } from "@/common/store/settings";
import { preferredLyricLanguage } from "@/common/lib/lyric-language";
import {
  NeteaseUser,
  NeteaseLyric,
  NeteaseCookie,
  NeteaseLocalImage,
  NeteaseLyricSchema,
  NeteaseTrackRecord,
  NeteaseNetworkImage
} from "@/common/netease/models";
import {
  PlayerClient,
  type PlayerMode,
  type PlayerState,
  type PlayerDevice,
  type PlayerCommand,
  type SpectrumFrame,
  type PlayerImageColors
} from "@mahiru/player/browser";
import AppToast from "@/common/components/display/toast";
import RendererImageConstants from "@/common/constants/image";
import type { TrackQuality } from "@/common/enum";

import type LegacyPlayer from "./core";
import RendererPlayerSession from "./session";
import RendererPlayerAudio from "./audio_rust";
import { toQueueItem, PlayerTracks } from "./tracks_rust";
import { emptyQueue, RemoteHistory, RemotePlaylist } from "./collections_rust";

export const enum RendererPlayerStatus {
  idle = 1,
  loading,
  playing,
  paused,
  error
}

const playerStatus = {
  idle: RendererPlayerStatus.idle,
  loading: RendererPlayerStatus.loading,
  playing: RendererPlayerStatus.playing,
  paused: RendererPlayerStatus.paused,
  error: RendererPlayerStatus.error
} as const;

type SpectrumListener = {
  fps: number;
  bands: Float32Array;
  callback: (bands: null | Float32Array) => void;
};
type LyricPreferences = {
  rmActive: boolean;
  tlActive: boolean;
  noteActive: boolean;
  tlLanguages?: string[];
};
const lyricKey = "player_rust_lyrics";

export default class RendererPlayer extends Listenable<
  "sessionChange" | "playlistChange" | "onCurrentTrackChange"
> {
  readonly audio: RendererPlayerAudio;
  readonly playlist: RemotePlaylist;
  readonly history: RemoteHistory;
  readonly session = new RendererPlayerSession();
  readonly current = {
    track: null as null | NeteaseTrackRecord,
    audio: null as null | { quality: TrackQuality },
    cover: null as null | NeteaseLocalImage | NeteaseNetworkImage,
    lyric: null as null | NeteaseLyric,
    rmActive: false,
    tlActive: false,
    tlLanguages: undefined as string[] | undefined,
    noteActive: false
  };

  private readonly tracks: PlayerTracks;
  private readonly client: PlayerClient;
  private readonly spectrum = new Set<SpectrumListener>();
  private readonly removeListeners: (() => void)[] = [];
  private state?: PlayerState;
  private artwork = new AbortController();
  private lyricRequest?: Promise<void>;
  private latestSpectrum: null | SpectrumFrame = null;
  private mainReady = false;
  private accountSync?: Promise<void>;

  constructor(
    client = new PlayerClient(() =>
      RendererIPC.NormalChannel.send("invoke_player_connection", undefined)
    )
  ) {
    super("RustPlayer");
    this.setUpdateMode("microtask");
    this.client = client;
    this.tracks = new PlayerTracks((ids) => {
      const state = this.state;
      if (!state) return;
      if (state.queue.order.some((id) => ids.has(id))) this.playlist.apply(state.queue, true);
      if (state.history.list.some((item) => ids.has(item.track.trackId)))
        this.history.apply(state.history, true);
      if (state.current && ids.has(state.current.trackId)) {
        this.current.track = this.tracks.record(state.current);
        this.loadArtwork(this.current.track, this.artwork);
        this.executeListeners();
      }
    });
    const send = (command: PlayerCommand) => this.perform(command);
    this.audio = new RendererPlayerAudio((command) => void send(command));
    this.playlist = new RemotePlaylist(this.tracks, send);
    this.history = new RemoteHistory(this.tracks, send);
    this.removeListeners.push(
      this.client.subscribe((state, reset) => this.apply(state, reset)),
      this.client.subscribeSpectrum((frame) => this.acceptSpectrum(frame)),
      this.playlist.addListener(() => this.executeListeners("playlistChange")),
      this.session.addListener(() => this.executeListeners("sessionChange"))
    );
    this.readLyricPreferences();
    window.addEventListener("storage", this.onStorage);
  }

  start() {
    this.client.start();
  }
  get snapshot() {
    return this.state;
  }
  get colors() {
    return this.state?.colors ?? null;
  }
  get mode(): PlayerMode {
    return this.state?.mode ?? "normal";
  }
  get selectedDeviceId() {
    return this.state?.deviceId ?? null;
  }

  get statusText() {
    switch (this.state?.transport.status) {
      case "loading":
      case "buffering":
      case "seeking":
        return "loading" as const;
      case "playing":
        return "playing" as const;
      case "ready":
      case "paused":
      case "ended":
        return "paused" as const;
      case "error":
        return "error" as const;
      default:
        return "idle" as const;
    }
  }

  get status() {
    return playerStatus[this.statusText];
  }
  get playing() {
    return this.statusText === "playing";
  }
  get loading() {
    return this.statusText === "loading";
  }
  get paused() {
    return this.statusText === "paused";
  }
  get error() {
    return this.statusText === "error";
  }
  get idle() {
    return this.statusText === "idle";
  }

  command<T = unknown>(command: PlayerCommand) {
    return this.client.execute<T>(command);
  }

  private async perform(command: PlayerCommand) {
    try {
      return await this.command(command);
    } catch (error) {
      AppToast.show({
        type: "error",
        text: error instanceof Error ? error.message : "播放器操作失败"
      });
    }
  }

  devices() {
    return this.command<PlayerDevice[]>({ type: "devices" });
  }
  setDevice(deviceId: null | string) {
    return this.command({ type: "outputDevice", deviceId });
  }
  palette(url: string, maxDimension?: number) {
    return this.command<PlayerImageColors>({ type: "palette", url, maxDimension });
  }
  setMode(mode: PlayerMode, playlistId = userStoreSnapshot()._user?.likedPlaylist.id) {
    return this.perform({ type: "mode", mode, playlistId });
  }

  subscribeSpectrum(count: number, fps: number, callback: SpectrumListener["callback"]) {
    const listener = {
      fps: Math.round(Math.min(60, Math.max(1, fps || 60))),
      bands: new Float32Array(Math.round(Math.min(1024, Math.max(1, count || 64)))),
      callback
    };
    this.spectrum.add(listener);
    this.updateSpectrumRate();
    drawBands(listener, this.latestSpectrum);
    return () => {
      this.spectrum.delete(listener);
      this.updateSpectrumRate();
    };
  }

  private updateSpectrumRate() {
    this.client.setSpectrumFps(
      Math.max(0, ...Array.from(this.spectrum, (listener) => listener.fps))
    );
  }

  private acceptSpectrum(frame: null | SpectrumFrame) {
    if (frame && this.state?.transport.sessionId !== frame.sessionId) return;
    this.latestSpectrum = frame;
    for (const listener of this.spectrum) drawBands(listener, frame);
  }

  private apply(state: PlayerState, reset: boolean) {
    const previous = this.state;
    this.state = state;
    const trackChanged =
      previous?.current?.trackId !== state.current?.trackId || previous?.userId !== state.userId;
    const metaChanged = previous?.current !== state.current || trackChanged;
    if (trackChanged) {
      this.artwork.abort();
      this.artwork = new AbortController();
      this.lyricRequest = undefined;
      this.current.lyric = null;
      this.current.cover = null;
      this.session.next(state.current?.trackId ?? 0);
    } else if (
      previous?.transport.sessionId !== state.transport.sessionId &&
      state.transport.sessionId !== null
    ) {
      this.session.updateSession();
    }
    this.tracks.setAccount(state.userId);
    const lyricChanged = previous?.lyric !== state.lyric;
    if (lyricChanged && state.lyric) this.current.lyric = NeteaseLyric.fromObject(state.lyric);
    if (metaChanged) {
      this.current.track = state.current ? this.tracks.record(state.current) : null;
      if (this.current.track) {
        this.tracks.hydrate([this.current.track.id]);
        this.loadArtwork(this.current.track, this.artwork);
      }
    }
    if (state.quality !== previous?.quality) {
      this.current.audio = state.quality ? { quality: state.quality as TrackQuality } : null;
    }
    this.playlist.apply(state.queue, previous?.userId !== state.userId);
    this.history.apply(state.history, previous?.userId !== state.userId);
    if (
      trackChanged ||
      previous?.transport.sessionId !== state.transport.sessionId ||
      !this.playing
    ) {
      if (this.latestSpectrum) this.acceptSpectrum(null);
    }
    this.audio.apply(state, reset);
    if (
      !reset &&
      RendererRuntime.currentWindowType === "main" &&
      state.transport.error &&
      state.transport.error !== previous?.transport.error
    ) {
      AppToast.show({ type: "error", text: state.transport.error });
    }
    if (
      metaChanged ||
      lyricChanged ||
      previous?.mode !== state.mode ||
      previous.quality !== state.quality ||
      previous.transport.status !== state.transport.status ||
      previous.colors !== state.colors ||
      previous.deviceId !== state.deviceId
    ) {
      this.executeListeners(trackChanged ? "onCurrentTrackChange" : undefined);
    }
    if (reset && this.mainReady)
      void this.syncPreferences().catch((error) => Log.warn("player setup", error));
  }

  private loadArtwork(track: NeteaseTrackRecord, controller: AbortController) {
    const picture = track.detail.al.picUrl;
    if (picture && !this.current.cover) {
      void import("@/common/netease/services/image")
        .then(async ({ default: images }) => {
          if (controller.signal.aborted || this.current.cover) return;
          this.current.cover = images.notwork(track.detail, RendererImageConstants.PlayerCoverSize);
          this.executeListeners();
          const cover = await images.local(
            track.detail,
            false,
            RendererImageConstants.PlayerCoverSize
          );
          if (cover && !controller.signal.aborted) {
            this.current.cover = cover;
            this.executeListeners();
          }
        })
        .catch(() => {});
    }
    if (
      ["main", "lyric", "radio", "display", "tray"].includes(RendererRuntime.currentWindowType) &&
      !this.current.lyric
    ) {
      void this.reloadLyric().catch((error) => {
        if (!controller.signal.aborted) Log.debug("player lyric", error);
      });
    }
  }

  async reloadLyric() {
    const track = this.current.track;
    const controller = this.artwork;
    if (!track) return;
    if (this.lyricRequest) return this.lyricRequest;
    const replace = Boolean(this.current.lyric);
    const loading = import("@/common/netease/services/lyric")
      .then(({ default: lyrics }) => lyrics.track(track.detail, controller))
      .then(async (lyric) => {
        if (controller.signal.aborted || (!replace && this.state?.lyric)) return;
        if (lyric.id !== track.id) throw new Error("加载歌词失败");
        this.current.lyric = lyric;
        this.executeListeners();
        await this.command({ type: "lyrics", trackId: track.id, lyric, replace });
      });
    this.lyricRequest = loading;
    try {
      await loading;
    } finally {
      if (this.lyricRequest === loading) this.lyricRequest = undefined;
    }
  }

  async synchronizeAccount() {
    const user = userStoreSnapshot()._user;
    const cookie = NeteaseCookie.get("MUSIC_U");
    const header = document.cookie;
    const credentials =
      cookie && !/(^|;\s*)MUSIC_U=/.test(header)
        ? [header, "MUSIC_U=" + cookie].filter(Boolean).join("; ")
        : header;
    await this.command({
      type: "account",
      account: {
        userId: cookie ? (user?.userId ?? 0) : 0,
        cookie: cookie && user?.userId ? credentials : null,
        vip: Boolean(cookie && NeteaseUser.isTrackVip(user))
      }
    });
  }

  setQuality(preference: TrackQuality) {
    return this.command({ type: "quality", preference });
  }

  enableMainSync() {
    if (this.mainReady) return;
    this.mainReady = true;
    if (this.state) void this.syncPreferences().catch((error) => Log.warn("player setup", error));
  }

  syncPreferences() {
    const previous = this.accountSync ?? Promise.resolve();
    const sync = previous.catch(() => {}).then(() => this.syncSettings());
    this.accountSync = sync;
    return sync;
  }

  private async syncSettings() {
    await this.synchronizeAccount();
    await this.setQuality(settingsStoreSnapshot()._settings.trackQuality.quality);
    const legacy = RendererCache.browser.getOne<ReturnType<typeof LegacyPlayer.save>>("app_player");
    const userId = userStoreSnapshot()._user?.userId;
    const legacyOwnerKey = "player_rust_legacy_owner";
    const owner = RendererCache.browser.getOne<number>(legacyOwnerKey);
    if (
      !userId ||
      (owner !== undefined && owner !== userId) ||
      this.state?.userId !== userId ||
      !legacy?.playlist?.playlist ||
      !legacy.history?.list
    )
      return;
    const entries = legacy.playlist.playlist.flatMap((record) => {
      const track = NeteaseTrackRecord.fromRecordObject(record);
      return track ? [toQueueItem(track)] : [];
    });
    const current = entries[legacy.playlist.position]?.trackId ?? null;
    await this.command({
      type: "importLegacy",
      queue: {
        ...emptyQueue,
        entries,
        order: entries.map((item) => item.trackId),
        current,
        shuffle: legacy.playlist._shuffle,
        repeat: legacy.playlist.repeat,
        markId: crypto.randomUUID()
      },
      history: {
        list: legacy.history.list.flatMap((record) => {
          const track = NeteaseTrackRecord.fromRecordObject(record);
          return track
            ? [
                {
                  track: toQueueItem(track),
                  playedMs: record.playDuration * 1000,
                  playedAtMs: record.time
                }
              ]
            : [];
        })
      },
      positionMs: Math.round(Math.max(0, legacy.audio.currentTime || 0) * 1000),
      volume: legacy.audio.volume
    });
    RendererCache.browser.setOne(legacyOwnerKey, userId);
  }

  get activeTranslationLanguages() {
    if (!this.current.tlActive) return [];
    const languages = this.current.lyric?.translationLanguages ?? [];
    const selected = this.current.tlLanguages?.filter((language) => languages.includes(language));
    if (selected?.length) return selected;
    const preferred = preferredLyricLanguage(languages);
    return preferred ? [preferred] : [];
  }

  toggleTranslationLanguage(language: string) {
    if (!this.current.lyric?.translationLanguages.includes(language)) return;
    const selected = this.activeTranslationLanguages;
    this.current.tlLanguages = selected.includes(language)
      ? selected.filter((value) => value !== language)
      : [...selected, language];
    this.current.tlActive = this.current.tlLanguages.length > 0;
    this.saveLyricPreferences();
  }

  toggleLyric(next: "rm" | "tl" | "note") {
    if (next === "rm" && this.current.lyric?.rmExisted)
      this.current.rmActive = !this.current.rmActive;
    if (next === "tl" && this.current.lyric?.tlExisted)
      this.current.tlActive = !this.current.tlActive;
    if (next === "note" && this.current.lyric?.canShowNotes)
      this.current.noteActive = !this.current.noteActive;
    this.saveLyricPreferences();
  }

  replaceLyricByAgent(content: string) {
    try {
      const result = NeteaseLyricSchema.safeParse(JSON.parse(content));
      if (!result.success) return { ok: false, reason: result.error.message };
      this.current.lyric = NeteaseLyric.fromObject(result.data);
      if (this.current.track && this.current.lyric) {
        void this.perform({
          type: "lyrics",
          trackId: this.current.track.id,
          lyric: this.current.lyric,
          replace: true
        });
      }
      this.executeListeners();
      return { ok: Boolean(this.current.lyric), reason: this.current.lyric ? "成功" : "解析失败" };
    } catch (error) {
      return { ok: false, reason: String(error) };
    }
  }

  private saveLyricPreferences() {
    const { rmActive, tlActive, noteActive, tlLanguages } = this.current;
    RendererCache.browser.setOne(lyricKey, { rmActive, tlActive, tlLanguages, noteActive });
    this.executeListeners();
  }

  private readLyricPreferences() {
    const preferences = RendererCache.browser.getOne<LyricPreferences>(lyricKey);
    if (preferences) Object.assign(this.current, preferences);
  }

  private onStorage = (event: StorageEvent) => {
    if (event.key !== lyricKey) return;
    this.readLyricPreferences();
    this.executeListeners();
  };

  override [Symbol.dispose]() {
    window.removeEventListener("storage", this.onStorage);
    this.client.dispose();
    this.tracks.dispose();
    this.artwork.abort();
    for (const remove of this.removeListeners) remove();
    this.playlist[Symbol.dispose]();
    this.history[Symbol.dispose]();
    super[Symbol.dispose]();
  }
}

function drawBands(listener: SpectrumListener, frame: null | SpectrumFrame) {
  if (!frame) {
    listener.callback(null);
    return;
  }
  // WASM 版也先分析固定 64 段，再按绘制所需的柱数取样。此处只处理显示密度。
  const count = listener.bands.length;
  const source = frame.bands;
  if (!source.length) return;
  for (let i = 0; i < count; i++) {
    const point = Math.min(
      source.length - 1,
      Math.max(0, ((i + 0.5) * source.length) / count - 0.5)
    );
    const left = Math.floor(point);
    const right = Math.min(left + 1, source.length - 1);
    const t = point - left;
    listener.bands[i] = source[left]! + (source[right]! - source[left]!) * t * t * (3 - 2 * t);
  }
  listener.callback(listener.bands);
}

let player: undefined | RendererPlayer;
export function getRendererPlayer() {
  if (!player) {
    player = new RendererPlayer();
    if (!RendererRuntime.isTest) player.start();
  }
  return player;
}
