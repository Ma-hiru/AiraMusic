import { useRef, useLayoutEffect, type CSSProperties } from "react";
import { motion, useIsPresent, AnimatePresence } from "motion/react";
import { RendererFormat } from "@/common/lib/format";

import FlowText from "./fit";
import type { FlowLine, FlowScene } from "./timeline";
import FlowLyricLine, { type WatchLyricTime, type FlowLineOptions } from "./line";

export type FlowScrollAnchor = { index?: number };

interface FlowStageProps {
  animate: boolean;
  scene: FlowScene;
  layoutMotion: boolean;
  options: FlowLineOptions;
  scrollAnchor?: FlowScrollAnchor;
}

const rowTransition = { duration: 0.47, ease: [0.29, 0.16, 0.22, 1] as const };
const retiredTransition = { ...rowTransition, duration: 0.68 };
const fadeTransition = { duration: 0.22, ease: "easeOut" as const };
const instant = { duration: 0 };
const exitVariant = {
  exit: (animate: boolean) => ({ opacity: 0, transition: animate ? fadeTransition : instant })
};
const creditSlide = { duration: 0.42, ease: [0.32, 0.08, 0.22, 1] as const };
const creditVariants = {
  exit: (advance: boolean) => ({
    y: advance ? "-100%" : 0,
    opacity: advance ? 1 : 0,
    transition: advance ? creditSlide : instant
  })
};

export default function FlowStage({
  scene,
  animate,
  options,
  layoutMotion,
  scrollAnchor
}: FlowStageProps) {
  const stage = useRef<HTMLDivElement>(null);
  const previous = scene.previous;
  const next = scene.next;
  const rows = scene.active.length ? scene.active : scene.current ? [scene.current] : [];
  const lead = scene.lead ?? scene.current;
  // 上一句、并唱与下一句共用一个纵向容器。只更换行位置和字号，保留仍在唱的节点和逐字进度。
  const slots = [
    ...(previous ? ([{ row: previous, role: "previous", track: 1 }] as const) : []),
    ...rows.map((row, index) => ({
      row,
      role: index === 0 ? ("current" as const) : ("response" as const),
      track: index + 2
    })),
    ...(next ? ([{ row: next, role: "next", track: Math.max(1, rows.length) + 2 }] as const) : [])
  ];

  useLayoutEffect(() => {
    const view = stage.current;
    if (!view || !scrollAnchor) return;
    const row =
      scrollAnchor.index === undefined
        ? null
        : view.querySelector<HTMLElement>(`[data-line-index="${scrollAnchor.index}"]`);
    if (!row) {
      view.scrollTop = 0;
      return;
    }
    // 使用网格行的布局坐标，避免退场和缩放影响计算。只滚动歌词视窗。
    const top = row.offsetTop;
    if (top < view.scrollTop || row.offsetHeight >= view.clientHeight) {
      view.scrollTop = top;
    } else {
      const bottom = top + row.offsetHeight;
      if (bottom > view.scrollTop + view.clientHeight) view.scrollTop = bottom - view.clientHeight;
    }
  }, [scrollAnchor]);

  return (
    <motion.div
      ref={stage}
      className="lyric-flow__stage"
      tabIndex={0}
      aria-label="播放歌词"
      layoutScroll>
      <div
        className="lyric-flow__scene"
        style={{ "--flow-row-count": Math.max(1, rows.length) } as CSSProperties}
        data-dense={rows.length >= 4}
        data-overlap={rows.length > 1}>
        <AnimatePresence initial={false} custom={animate} mode="popLayout">
          {slots.map(({ row, role, track }) => {
            const active = role === "current" || role === "response";
            const primary = row === lead;
            const transition = animate
              ? role === "previous"
                ? retiredTransition
                : rowTransition
              : instant;
            return (
              <motion.div
                key={row.index}
                className="lyric-flow__slot"
                style={{ gridRow: track }}
                exit="exit"
                data-role={role}
                data-lead={primary}
                data-side={row.side}
                variants={exitVariant}
                transition={transition}
                data-line-index={row.index}
                layout={layoutMotion && "position"}
                initial={animate ? { opacity: 0, y: 9 } : false}
                animate={{ opacity: active ? 1 : role === "previous" ? 0.58 : 0.73, y: 0 }}>
                <FlowText
                  fit={active ? (primary ? "lead" : "voice") : undefined}
                  scaleDuration={animate ? transition.duration * 1000 : undefined}>
                  <div className="lyric-flow__group">
                    <FlowLyricLine
                      active={active}
                      line={row.line}
                      details={active}
                      segment
                      {...options}
                    />
                    {active && <FlowRange range={row.line} watchTime={options.watchTime} />}
                  </div>
                </FlowText>
              </motion.div>
            );
          })}
          {scene.wait && (
            <motion.div
              key="wait"
              className="lyric-flow__wait"
              exit="exit"
              variants={exitVariant}
              animate={{ opacity: 1, y: 0 }}
              transition={animate ? fadeTransition : instant}
              initial={animate ? { opacity: 0, y: 8 } : false}>
              <p>{scene.wait.label}</p>
              <FlowRange range={scene.wait} watchTime={options.watchTime} waiting />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="lyric-flow__credits">
          <AnimatePresence initial={false} custom={animate}>
            {scene.credit && (
              <CreditPanel
                key={scene.credit.index}
                animate={animate}
                options={options}
                row={scene.credit}
              />
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.div>
  );
}

function CreditPanel({
  row,
  animate,
  options
}: {
  row: FlowLine;
  animate: boolean;
  options: FlowLineOptions;
}) {
  const present = useIsPresent();
  return (
    <motion.div
      className="lyric-flow__credit-panel"
      exit="exit"
      inert={!present}
      animate={{ y: 0 }}
      data-credit={row.index}
      variants={creditVariants}
      initial={animate ? { y: "100%" } : false}
      transition={animate ? creditSlide : instant}>
      <FlowLyricLine line={row.line} {...options} />
    </motion.div>
  );
}

function FlowRange({
  range,
  watchTime,
  waiting = false
}: {
  waiting?: boolean;
  watchTime: WatchLyricTime;
  range: { endTime: number; startTime: number };
}) {
  const rail = useRef<HTMLDivElement>(null);
  const { endTime, startTime } = range;
  useLayoutEffect(() => {
    let last = -1;
    return watchTime((time) => {
      const progress = Math.max(
        0,
        Math.min(1, (time - startTime) / Math.max(1, endTime - startTime))
      );
      const fill = Math.round(progress * 1000);
      if (fill === last) return;
      last = fill;
      rail.current?.style.setProperty("--flow-range-progress", `${fill / 10}%`);
    });
  }, [startTime, endTime, watchTime]);
  return (
    <div ref={rail} className="lyric-flow__range" aria-hidden="true" data-waiting={waiting}>
      {!waiting && <time>{RendererFormat.duration(endTime / 1000, "s")}</time>}
    </div>
  );
}
