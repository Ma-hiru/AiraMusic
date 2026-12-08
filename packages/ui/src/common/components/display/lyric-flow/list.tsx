import { useRef, useEffect, useCallback, useLayoutEffect } from "react";
import { RendererFormat } from "@/common/lib/format";

import type { FlowLine } from "./timeline";
import FlowLyricLine, { type FlowLineOptions } from "./line";

interface FlowLyricListProps {
  anchor?: number;
  smooth: boolean;
  options: FlowLineOptions;
  rows: readonly FlowLine[];
  activeRows: ReadonlySet<number>;
}

export default function FlowLyricList({
  rows,
  anchor,
  smooth,
  options,
  activeRows
}: FlowLyricListProps) {
  const list = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);
  const browsing = useRef(false);
  const resume = useRef<number>(undefined);

  const center = useCallback((animate: boolean) => {
    const view = list.current;
    const row = view?.querySelector<HTMLElement>("[data-anchor]");
    if (!view || !row) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && view.contains(selection.anchorNode)) return;
    const top = row.offsetTop + (row.offsetHeight - view.clientHeight) / 2;
    view.scrollTo?.({ top, behavior: animate ? "smooth" : "instant" });
  }, []);

  // 播放跨行时将当前行滑到中央，手动滚动或选择文字时让出列表控制权。
  useLayoutEffect(() => {
    if (!browsing.current) center(initialized.current && smooth);
    initialized.current = true;
  }, [anchor, center, rows, smooth]);

  const browse = useCallback(() => {
    const view = list.current;
    if (!browsing.current && view) view.scrollTo?.({ top: view.scrollTop, behavior: "instant" });
    browsing.current = true;
    window.clearTimeout(resume.current);
    resume.current = window.setTimeout(() => {
      browsing.current = false;
      center(smooth);
    }, 3000);
  }, [center, smooth]);

  useEffect(() => () => window.clearTimeout(resume.current), []);

  return (
    <div
      ref={list}
      className="lyric-flow__list"
      tabIndex={0}
      aria-label="歌词列表"
      onWheel={browse}
      onTouchMove={browse}
      onPointerDown={browse}
      onKeyDown={(event) => {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key))
          browse();
      }}>
      {rows.map(({ line, index }) => (
        <div
          key={index}
          className="lyric-flow__list-row"
          data-anchor={anchor === index || undefined}
          aria-current={activeRows.has(index) || undefined}>
          <time>{RendererFormat.duration(line.startTime / 1000, "s")}</time>
          {line.wait ? (
            <span className="lyric-flow__line">{index === 0 ? "前奏" : "间奏"}</span>
          ) : (
            <FlowLyricLine line={line} active={activeRows.has(index)} selectable {...options} />
          )}
        </div>
      ))}
    </div>
  );
}
