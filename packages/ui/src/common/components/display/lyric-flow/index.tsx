import { cx } from "@emotion/css";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import {
  memo,
  useRef,
  type FC,
  useMemo,
  type Ref,
  useState,
  useCallback,
  useLayoutEffect,
  type ComponentType,
  type CSSProperties,
  type ComponentProps,
  useImperativeHandle
} from "react";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useWindowVisible } from "@/common/hooks/use-window-visible";
import type { SceneIndex } from "@/common/lib/lyric-playback";
import type ClassicLyric from "@/common/components/display/lyric";
import type { LyricRef } from "@/common/components/display/lyric";
import type { LyricAppearanceSettings } from "@/common/netease/models";
import type { LyricLineExtended } from "@/common/components/display/lyric/utils";

import FlowLyricList from "./list";
import FlowStage, { type FlowScrollAnchor } from "./stage";
import type { WatchLyricTime, FlowLineOptions } from "./line";
import { type FlowScene, createFlowTimeline } from "./timeline";

export interface FlowDecorationProps {
  time: number;
  watchTime: WatchLyricTime;
  lines: readonly LyricLineExtended[];
}

export interface LyricFlowRef extends LyricRef {
  calcLayout(revealCurrent?: boolean): void;
}

export type LyricFlowProps = Omit<ComponentProps<typeof ClassicLyric>, "ref"> &
  Partial<Pick<LyricAppearanceSettings, "font" | "highlight" | "nextAlign">> & {
    showList?: boolean;
    showSource?: boolean;
    ref?: Ref<LyricFlowRef>;
    decoration?: ComponentType<FlowDecorationProps>;
  };

type Timeline = ReturnType<typeof createFlowTimeline>;
type Frame = {
  animate: boolean;
  scene: FlowScene;
  timeline: Timeline;
  edge: number | SceneIndex;
  scrollAnchor?: FlowScrollAnchor;
};
const fadeTransition = { duration: 0.22, ease: "easeOut" as const };
const instantTransition = { duration: 0 };

const LyricFlow: FC<LyricFlowProps> = ({
  ref,
  className,
  onWordClick,
  onArtistClick,
  lyric,
  playing,
  children,
  fontSize,
  rmActive,
  tlActive,
  noteActive,
  activeColor,
  tlLanguages,
  inactiveColor,
  spring = true,
  font = "system",
  showList = false,
  showSource = true,
  highlight = "text",
  crossAlign = "left",
  nextAlign = "voice",
  mainAlign = "center",
  decoration: Decoration
}) => {
  const visible = useWindowVisible();
  const reducedMotion = useReducedMotion();
  const canAnimate = Boolean(visible && playing && spring && !reducedMotion && !showList);
  const canAnimateRef = useLatestRef(canAnimate);
  const { data, embeds, duration } = lyric ?? {};
  const timeline = useMemo(
    () => createFlowTimeline({ data: data ?? [], embeds, duration }),
    [data, embeds, duration]
  );
  const clock = timeline.timeManager;
  const { playback } = timeline;
  useLayoutEffect(() => playback.connect(), [playback]);
  const [frame, setFrame] = useState<Frame>();
  const frameRef = useRef<Frame | undefined>(undefined);
  const lastTime = useRef(0);
  const subscribers = useRef(new Set<(time: number) => void>());

  const watchTime = useCallback<WatchLyricTime>(
    (paint) => {
      const watchers = subscribers.current;
      watchers.add(paint);
      paint(clock.getCurrentTime());
      return () => {
        watchers.delete(paint);
      };
    },
    [clock]
  );

  const sync = useCallback(
    (snap = false, revealCurrent = false) => {
      const time = clock.getCurrentTime();
      const previous = frameRef.current;
      const step = time - lastTime.current;
      if (!snap && step === 0 && previous?.timeline === timeline) return;
      lastTime.current = time;
      const state = playback.tick(time, snap);
      const edge = state ?? timeline.edgeAt();
      const changedTimeline = previous?.timeline !== timeline;
      const animate =
        !snap && !changedTimeline && step >= 0 && step <= 250 && canAnimateRef.current;
      if (snap || changedTimeline || previous?.edge !== edge) {
        // WASM 已经定位所有声部和上下句，经典计时器只在独立的 JS 路径更新索引。
        if (!state) clock.update(0);
        const scene = timeline.readScene(state);
        // 只有跳转、换轴和显式补位才更新锚点。连续播放跨行时保留手动滚动位置。
        const scrollAnchor =
          revealCurrent || changedTimeline
            ? { index: (scene.lead ?? scene.current)?.index }
            : previous?.scrollAnchor;
        const next = { timeline, scene, edge, animate, scrollAnchor };
        frameRef.current = next;
        setFrame(next);
      }
      for (const paint of subscribers.current) paint(time);
    },
    [clock, timeline, canAnimateRef, playback]
  );

  const calcLayout = useCallback((revealCurrent = true) => sync(true, revealCurrent), [sync]);
  useImperativeHandle(
    ref,
    () => ({
      calcLayout,
      setCurrentTime: clock.setCurrentTime,
      update(delta) {
        if (delta !== 0) clock.setCurrentTime(clock.getCurrentTime() + delta);
        sync();
      }
    }),
    [calcLayout, clock, sync]
  );

  useLayoutEffect(() => {
    calcLayout();
  }, [calcLayout, showList]);

  const scene: FlowScene = frame?.timeline === timeline ? frame.scene : { active: [] };
  const animate = canAnimate && frame?.timeline === timeline && frame.animate;
  const options = useMemo<FlowLineOptions>(
    () => ({
      hasRm: lyric?.rmExisted,
      hasTl: lyric?.tlExisted,
      rmActive: !!rmActive,
      tlActive: !!tlActive,
      noteActive: !!noteActive,
      crossAlign,
      tlLanguages,
      onArtistClick,
      onWordClick,
      watchTime,
      watchWords: playback.watchWords
    }),
    [
      lyric?.rmExisted,
      lyric?.tlExisted,
      rmActive,
      tlActive,
      noteActive,
      crossAlign,
      tlLanguages,
      onArtistClick,
      onWordClick,
      watchTime,
      playback
    ]
  );
  const colors = {
    "--flow-main-size": typeof fontSize === "number" ? `${fontSize}px` : undefined,
    "--flow-accent": activeColor,
    "--flow-unsung": inactiveColor
  } as CSSProperties;
  const source = showSource ? lyric?.tips : undefined;
  const listFocus = scene.current ?? scene.credit;
  const activeRows = new Set(showList ? scene.active.map((row) => row.index) : []);
  if (showList && listFocus) activeRows.add(listFocus.index);

  return (
    <div
      className={cx("lyric-flow", className)}
      style={colors}
      data-font={font}
      data-highlight={highlight}
      data-main-align={mainAlign}
      data-next-align={nextAlign}
      data-cross-align={crossAlign}
      data-motion={spring && !reducedMotion ? "full" : "reduced"}>
      <div className="lyric-flow__body">
        <AnimatePresence initial={false}>
          {Decoration && !showList && (
            <motion.div
              key="decoration"
              className="lyric-flow__decoration"
              aria-hidden="true"
              exit={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              initial={{ opacity: 0 }}
              transition={reducedMotion ? instantTransition : fadeTransition}>
              <Decoration
                watchTime={watchTime}
                lines={timeline.lines}
                time={clock.getCurrentTime()}
              />
            </motion.div>
          )}
        </AnimatePresence>
        {showList ? (
          <FlowLyricList
            options={options}
            rows={timeline.rows}
            activeRows={activeRows}
            smooth={spring && !reducedMotion}
            anchor={listFocus?.index ?? scene.next?.index}
          />
        ) : (
          <FlowStage
            scene={scene}
            animate={animate}
            options={options}
            layoutMotion={canAnimate}
            scrollAnchor={frame?.timeline === timeline ? frame.scrollAnchor : undefined}
          />
        )}
      </div>
      {(source || children) && (
        <div className="lyric-flow__footer">
          {source && (
            <p className="lyric-flow__source" title={source}>
              {source}
            </p>
          )}
          {children}
        </div>
      )}
    </div>
  );
};

export default memo(LyricFlow);
