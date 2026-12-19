import { useEffect, useLayoutEffect } from "react";
import { watchPlayerFrames } from "@/common/lib/player-frames";
import type RendererPlayerAudio from "@/common/player/audio";

type Sync = (snap?: boolean, reveal?: boolean) => void;

export function useLyricFrames(
  audio: RendererPlayerAudio,
  visible: boolean,
  lyric: Optional<NeteaseLyricModel>,
  trackId: Optional<number>,
  sync: Sync
) {
  useLayoutEffect(() => {
    if (visible) sync(true, true);
  }, [lyric, trackId, sync, visible]);

  useEffect(() => {
    if (!visible) return;
    let unsubscribe: undefined | (() => void);
    const stop = () => {
      unsubscribe?.();
      unsubscribe = undefined;
    };
    // 开发时可显式打开 User Timing，默认不采样。及时清理条目，避免长时间
    // 播放时在 Performance 时间轴中留存整首歌的逐帧数据。
    const trace = import.meta.env.DEV && sessionStorage.getItem("aira.lyric.timing") === "1";
    const update = () => {
      if (audio.paused || audio.instance.seeking || audio.instance.ended) {
        stop();
        return;
      }
      if (!trace) {
        sync();
        return;
      }
      const start = performance.now();
      sync();
      performance.measure("aira.lyric.sync", { start });
      performance.clearMeasures("aira.lyric.sync");
    };
    const start = () => {
      if (!unsubscribe && !audio.paused && !audio.instance.seeking && !audio.instance.ended)
        unsubscribe = watchPlayerFrames(update);
    };
    const snap = () => {
      stop();
      sync(true, false);
    };
    const seeked = () => {
      stop();
      sync(true, true);
      start();
    };
    const events = [
      ["pause", snap],
      ["seeking", snap],
      ["seeked", seeked],
      ["loadstart", snap],
      ["loadedmetadata", snap],
      ["ended", snap],
      ["waiting", snap],
      ["playing", start]
    ] as const;
    for (const [event, listener] of events) audio.addEventListener(event, listener);
    start();
    return () => {
      stop();
      for (const [event, listener] of events) audio.removeEventListener(event, listener);
    };
  }, [audio, sync, visible]);
}
