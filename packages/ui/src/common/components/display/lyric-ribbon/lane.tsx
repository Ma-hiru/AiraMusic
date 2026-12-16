import { useRef, useMemo, useState, useCallback, useLayoutEffect } from "react";
import { RendererFormat } from "@/common/lib/format";
import { BinarySearch } from "@/common/utils/binary-search";
import type { LyricRow, LyricMoment } from "@/common/lib/lyric-timeline";
import type { WatchWords, LyricPlayback } from "@/common/lib/lyric-playback";

import type { LyricRibbonProps } from "./index";
import { useLyricDrag } from "../lyric-shared/gesture";
import { type RibbonWord, createRibbonMetrics } from "./metrics";
import { TrackRow, TrackReadings } from "../lyric-shared/auxiliary";

const emptyMetrics = createRibbonMetrics([]);
interface RowBox {
  font: string;
  width: number;
  words: RibbonWord[];
}

interface LaneProps {
  index: number;
  rows: LyricRow[];
  watch: WatchWords;
  moment: LyricMoment;
  options: LyricRibbonProps;
  registerLane: LyricPlayback["registerLane"];
}

export default function Lane({ rows, index, watch, moment, options, registerLane }: LaneProps) {
  const { onHold, onScrub, noteActive } = options;
  const track = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLOutputElement>(null);
  const metrics = useRef(emptyMetrics);
  const time = useRef(0);
  const preview = useRef<number>(undefined);
  const anchor = moment.anchor!.order;
  const cursor = Math.max(
    0,
    BinarySearch.findLastByMonotonicPredicate(rows, (row) => row.order <= anchor)
  );
  const row = rows[cursor]!;
  const active = moment.active.includes(row);

  const chunk = Math.floor(cursor / 4) * 4;
  const [padding, setPadding] = useState(4);
  const lines = useMemo(
    () => rows.slice(Math.max(0, chunk - padding), chunk + 4 + padding),
    [rows, chunk, padding]
  );
  const cache = useMemo(() => new WeakMap<LyricRow, RowBox>(), []);
  const lastX = useRef<number>(NaN);
  const idle = useRef<number>(undefined);
  const moved = useRef(0);
  const place = useCallback((x: number) => {
    const el = track.current;
    if (!el || x === lastX.current) return;
    el.style.transform = "translateX(" + -x + "px)";
    if (Number.isFinite(lastX.current) && !document.hidden) {
      // 只给正在移动的轨道提示合成。静止、缓冲或暂停后自动释放，无需为每个词建层。
      moved.current = performance.now();
      if (idle.current === undefined) {
        el.toggleAttribute("data-moving", true);
        const release = () => {
          const remaining = 180 - (performance.now() - moved.current);
          if (remaining > 0) {
            idle.current = window.setTimeout(release, remaining);
            return;
          }
          el.removeAttribute("data-moving");
          idle.current = undefined;
        };
        idle.current = window.setTimeout(release, 180);
      }
    }
    lastX.current = x;
  }, []);
  useLayoutEffect(() => {
    const el = track.current;
    return () => {
      window.clearTimeout(idle.current);
      idle.current = undefined;
      el?.removeAttribute("data-moving");
    };
  }, []);
  useLayoutEffect(() => {
    const el = track.current;
    const viewport = el?.parentElement;
    if (!el || !viewport) return;
    let unregister: undefined | (() => void);
    let width = -1,
      height = -1,
      viewWidth = -1;
    const measure = (force = false) => {
      // 使用同一个未缩放的坐标系。窗口平移只重新读取行框，未变宽的保留行
      // 直接复用相对字框，避免每次换窗重新遍历所有 ruby 和正文节点。
      const bounds = el.getBoundingClientRect();
      const available = viewport.clientWidth;
      if (!force && width === bounds.width && height === bounds.height && available === viewWidth)
        return;
      width = bounds.width;
      height = bounds.height;
      viewWidth = available;
      const style = getComputedStyle(el);
      const font = style.fontFamily + " " + style.fontSize + (noteActive ? " ruby" : "");
      const words: RibbonWord[] = [];
      const widths: number[] = [];
      for (let i = 0; i < lines.length; i++) {
        const row = lines[i]!;
        const node = el.children[i] as HTMLElement;
        const box = node.getBoundingClientRect();
        let saved = cache.get(row);
        if (force || !saved || saved.width !== box.width || saved.font !== font) {
          const local: RibbonWord[] = [];
          for (const span of node.querySelectorAll<HTMLElement>("[data-word]")) {
            const word = span.getBoundingClientRect();
            local.push({
              left: word.left - box.left,
              right: word.right - box.left,
              start: Number(span.dataset["word"]),
              end: Number(span.dataset["end"])
            });
          }
          saved = { width: box.width, font, words: local };
          cache.set(row, saved);
        }
        widths.push(saved.width);
        const offset = box.left - bounds.left;
        for (const w of saved.words)
          words.push({
            start: w.start,
            end: w.end,
            left: w.left + offset,
            right: w.right + offset
          });
      }
      // 每四行换一次窗。为两侧留出拖动预览，短句密集时才扩展预读。
      const start = Math.max(0, chunk - padding);
      const side = (from: number, step: number) => {
        let sum = 0,
          n = 0;
        for (let i = from; i >= 0 && i < widths.length && sum < available * 1.5; i += step) {
          sum += widths[i]!;
          n++;
        }
        if (
          sum < available * 1.5 &&
          n === padding &&
          (step < 0 ? start > 0 : start + lines.length < rows.length)
        )
          return padding + 2;
        return n;
      };
      const next = Math.min(
        10,
        Math.max(3, side(chunk - start - 1, -1), side(chunk + 4 - start, 1))
      );
      // 窗口首行没有前置分隔符。若刚好靠这个点达到预读宽度，缩窗后会再次
      // 扩窗。收缩时多留一行，让参与宽度判断的行始终保有原来的分隔符。
      if (next > padding) setPadding(next);
      else if (next + 1 < padding) setPadding(next + 1);
      const m = createRibbonMetrics(words);
      metrics.current = m;
      unregister?.();
      unregister = registerLane(index, {
        anchors: m.anchors,
        move(ms, x) {
          time.current = ms;
          if (preview.current === undefined) place(x ?? m.follow(ms));
        }
      });
      if (preview.current !== undefined) place(m.position(preview.current));
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => measure()) : undefined;
    observer?.observe(el);
    observer?.observe(viewport);
    const fontChanged = () => measure(true);
    document.fonts?.addEventListener("loadingdone", fontChanged);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", fontChanged);
      unregister?.();
    };
  }, [lines, cache, registerLane, index, place, chunk, padding, rows.length, noteActive]);
  const gesture = useLyricDrag(() => {
    if (!onScrub) return;
    const m = metrics.current;
    const origin = m.follow(time.current);
    return {
      move(_, dx) {
        const next = m.timeAt(origin - dx);
        preview.current = next;
        place(metrics.current.position(next));
        if (label.current) label.current.textContent = RendererFormat.duration(next / 1000, "s");
      },
      finish(cancelled) {
        const target = preview.current;
        preview.current = undefined;
        if (label.current) label.current.textContent = "";
        if (!cancelled && target !== undefined) onScrub(target);
        else place(metrics.current.follow(time.current));
      }
    };
  }, onHold);
  return (
    <div className="lyric-ribbon__lane" data-lane={index} data-active={active}>
      <div className="lyric-ribbon__viewport" {...gesture}>
        <div ref={track} className="lyric-ribbon__track">
          {lines.map((item) => (
            <div
              key={item.order}
              data-kind={item.kind}
              data-row={item.order}
              data-voice={item.voice}
              data-current={row === item}
              data-active={row === item && active}>
              <TrackRow row={item} watch={watch} options={options} />
            </div>
          ))}
        </div>
      </div>
      <output ref={label} />
      <div className="lyric-ribbon__readings">
        {(moment.anchor === row || (moment.anchor?.kind === "vocal" && row.kind === "vocal")) && (
          <TrackReadings row={row} options={options} />
        )}
      </div>
    </div>
  );
}
