import {
  useRef,
  useMemo,
  type Ref,
  useState,
  useCallback,
  useLayoutEffect,
  useImperativeHandle
} from "react";
import { type SceneIndex, createLyricPlayback } from "@/common/lib/lyric-playback";
import { type LyricMoment, createLyricTimeline } from "@/common/lib/lyric-timeline";

import type { LyricArtistClick } from "../lyric/lyric-embed";

export interface LyricClockRef {
  sync(time: number, seek?: boolean): void;
}

export interface SyncedLyricProps {
  ref?: Ref<LyricClockRef>;
  showList?: boolean;
  rmActive?: Optional<boolean>;
  tlActive?: Optional<boolean>;
  noteActive?: Optional<boolean>;
  tlLanguages?: readonly string[];
  lyric: Optional<NeteaseLyricModel>;
  onWordClick?: (time: number) => void;
  onArtistClick?: LyricArtistClick;
}

// 预留空间只受整首歌提供的语言和用户开关影响，避免个别句子缺一行译文时改变正文字号。
export function readingCount({ lyric, rmActive, tlActive, tlLanguages }: SyncedLyricProps) {
  return (
    Number(!!(rmActive && lyric?.rmExisted)) +
    (tlActive && lyric?.tlExisted ? tlLanguages?.length || 1 : 0)
  );
}

export function useLyricClock({ ref, lyric }: SyncedLyricProps, mode: "ribbon" | "vertical") {
  const { data, embeds, duration } = lyric ?? {};
  const timeline = useMemo(() => {
    const timeline = createLyricTimeline({ data: data ?? [], embeds, duration });
    const playback = createLyricPlayback(mode, timeline.rows);
    return { ...timeline, playback };
  }, [data, embeds, duration, mode]);
  const time = useRef(0);
  const previous = useRef<SceneIndex | LyricMoment>(undefined);
  const [moment, setMoment] = useState<LyricMoment>({ active: [] });
  const [seekId, setSeekId] = useState(0);
  const { rows, playback } = timeline;
  const sync = useCallback(
    (ms: number, seek = false) => {
      time.current = ms;
      const scene = playback.tick(ms, seek);
      const next = scene ?? timeline.at(ms);
      // 普通帧停在共享缓冲内。只在声部集合或锚点改变时交给 React 换行。
      if (previous.current !== next) {
        previous.current = next;
        setMoment(
          scene
            ? { anchor: rows[Math.max(0, scene.anchor)], active: scene.active.map((i) => rows[i]!) }
            : (next as LyricMoment)
        );
      }
      if (seek) setSeekId((v) => v + 1);
    },
    [timeline, playback, rows]
  );
  useLayoutEffect(() => {
    const release = playback.connect();
    sync(time.current);
    return release;
  }, [playback, sync]);
  useImperativeHandle(ref, () => ({ sync }), [sync]);
  return { timeline, moment, watch: playback.watchWords, seekId };
}
