import type {
  PlayerMode,
  PlayerState,
  PlayerClient,
  PlayerRepeat,
  PlayerCommand
} from "@mahiru/player/browser";

type NativeTrack = {
  id: number;
  name: string;
  detail: { name: string; ar: { name: string }[]; al: { name: string; picUrl?: null | string } };
};

export type NativePlayback = {
  mode: PlayerMode;
  shuffle: boolean;
  repeat: PlayerRepeat;
  track: null | NativeTrack;
  lyric: null | NeteaseLyricModel;
  status: "idle" | "error" | "paused" | "loading" | "playing";
};

/** 主进程和每个 renderer 都从同一个音频服务读状态，不依赖主窗口转发。 */
export class MainPlayer {
  static client?: PlayerClient;
  static onError?: (error: unknown) => void;

  static get state() {
    return this.client?.state;
  }

  static execute<T = unknown>(command: PlayerCommand) {
    const client = this.client;
    if (!client) return Promise.reject(new Error("播放器服务尚未启动"));
    return client.execute<T>(command);
  }

  static send(command: PlayerCommand) {
    void this.execute(command).catch((error) => this.onError?.(error));
  }

  static subscribeTrack(listener: (meta: NativePlayback) => void) {
    let previous: undefined | PlayerState;
    return this.client?.subscribe((state) => {
      if (
        previous?.current === state.current &&
        previous?.transport.status === state.transport.status &&
        previous?.lyric === state.lyric &&
        previous?.queue.repeat === state.queue.repeat &&
        previous?.queue.shuffle === state.queue.shuffle &&
        previous?.mode === state.mode
      )
        return;
      previous = state;
      listener({
        track: this.track(state),
        status: this.status(state),
        lyric: state.lyric,
        repeat: state.queue.repeat,
        shuffle: state.queue.shuffle,
        mode: state.mode
      });
    });
  }

  static track(state = this.state): null | NativeTrack {
    const item = state?.current;
    const summary = item?.summary;
    if (!item || !summary) return null;
    return {
      id: item.trackId,
      name: summary.name,
      detail: {
        name: summary.name,
        ar: summary.artists.map((name) => ({ name })),
        al: { name: summary.album, picUrl: summary.coverUrl }
      }
    };
  }

  static status(state = this.state): NativePlayback["status"] {
    switch (state?.transport.status) {
      case "ready":
      case "ended":
      case "paused":
        return "paused";
      case "buffering":
      case "seeking":
      case "loading":
        return "loading";
      case "playing":
        return "playing";
      case "error":
        return "error";
      default:
        return "idle";
    }
  }

  static subscribeProgress(
    listener: (progress: { trackID?: number; currentTime: number }) => void
  ) {
    return this.client?.subscribe((state) =>
      listener({
        trackID: state.current?.trackId,
        currentTime: state.transport.positionMs / 1000
      })
    );
  }
}
