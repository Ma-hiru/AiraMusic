export type PlayerConnection = { token: string; endpoint: string };
export type PlayerQuality = "SQ" | "128K" | "192K" | "320K" | "Hi-Res";
export type PlayerMode = "fm" | "normal" | "intelligence";
export type PlayerRepeat = "all" | "off" | "one";
export type TrackOrigin = { sourceId: null | number; kind: NeteaseTrackRecordSourceType };
export type TrackSummary = {
  name: string;
  album: string;
  artists: string[];
  durationMs: number;
  coverUrl: null | string;
};
export type QueueItem = { trackId: number; origin: TrackOrigin; summary?: null | TrackSummary };
export type HistoryItem = { playedMs: number; track: QueueItem; playedAtMs: number };
export type PlayerQueue = {
  markId: string;
  order: number[];
  version: number;
  shuffle: boolean;
  entries: QueueItem[];
  repeat: PlayerRepeat;
  current: null | number;
};
export type PlayerHistory = { list: HistoryItem[] };
export type PlayerImageColors = {
  coverColors: string[];
  palettes: {
    accent?: Record<"ink" | "fill" | "hover" | "active", string>;
  } & Record<
    "error" | "neutral" | "primary" | "tertiary" | "secondary" | "neutralVariant",
    Record<number, string>
  >;
};
export type PlayerDevice = { id: string; name: string; isDefault: boolean };
export type SpectrumFrame = { bands: number[]; sessionId: number; sampleRate: number };
export type PlayerTransport = {
  cached: boolean;
  playedMs: number;
  seekable: boolean;
  bufferedMs: number;
  positionMs: number;
  seekVersion: number;
  error: null | string;
  sessionId: null | number;
  durationMs: null | number;
  endedSessionId: null | number;
  status:
    | "idle"
    | "ended"
    | "error"
    | "ready"
    | "paused"
    | "loading"
    | "playing"
    | "seeking"
    | "buffering";
};
export type PlayerState = {
  muted: boolean;
  userId: number;
  volume: number;
  mode: PlayerMode;
  queue: PlayerQueue;
  history: PlayerHistory;
  deviceId: null | string;
  current: null | QueueItem;
  preference: PlayerQuality;
  transport: PlayerTransport;
  quality: null | PlayerQuality;
  lyric: null | NeteaseLyricModel;
  colors: null | PlayerImageColors;
};
export type PlayerAccount = { vip: boolean; userId: number; cookie: null | string };

export type PlayerCommand =
  | { type: "devices" }
  | { type: "muteToggle" }
  | { type: "mute"; muted: boolean }
  | { fps: number; type: "spectrum" }
  | { type: "volume"; volume: number }
  | { delta: number; type: "volumeStep" }
  | { type: "shuffle"; enabled: boolean }
  | { type: "repeat"; mode: PlayerRepeat }
  | { type: "account"; account: PlayerAccount }
  | { entries: QueueItem[]; type: "queueAddList" }
  | { type: "quality"; preference: PlayerQuality }
  | { type: "outputDevice"; deviceId: null | string }
  | { url: string; type: "palette"; maxDimension?: number }
  | { play?: boolean; trackId: number; type: "queueSelect" }
  | { trackId: number; type: "queueRemove" | "historyRemove" }
  | { type: "mode"; mode: PlayerMode; playlistId?: null | number }
  | { type: "next" | "play" | "stop" | "pause" | "toggle" | "previous" }
  | { type: "seek"; play?: boolean; positionMs: number; sessionId?: null | number }
  | { play?: boolean; entry: QueueItem; type: "queueAdd"; position: "end" | "next" }
  | { type: "lyrics"; trackId: number; replace?: boolean; lyric: NeteaseLyricModel }
  | { type: "fmDislike" | "queueClear" | "repeatCycle" | "historyClear" | "shuffleToggle" }
  | {
      play?: boolean;
      markId?: string;
      entries: QueueItem[];
      type: "queueReplace";
      trackId: null | number;
    }
  | {
      volume: number;
      positionMs: number;
      queue: PlayerQueue;
      type: "importLegacy";
      history: PlayerHistory;
    };
