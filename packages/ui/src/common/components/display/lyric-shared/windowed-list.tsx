import {
  useRef,
  useMemo,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
  useLayoutEffect
} from "react";
import { useLatestRef } from "@/common/hooks/use-latest-ref";

// 译文、注音和多列署名都会改变行高。未挂载的行先估高，挂载后用实测差值
// 更新树状数组。滚动时可以直接按像素查找行号，不需要逐行累加整首歌。
function listSizes(count: number) {
  const estimate = 64;
  const heights = new Float64Array(count).fill(estimate);
  const tree = new Float64Array(count + 1);
  const offset = (end: number) => {
    let total = end * estimate;
    for (let i = end; i > 0; i -= i & -i) total += tree[i]!;
    return total;
  };
  return {
    offset,
    measure(index: number, height: number) {
      if (!height || heights[index] === height) return false;
      const delta = height - heights[index]!;
      heights[index] = height;
      for (let i = index + 1; i <= count; i += i & -i) tree[i] = tree[i]! + delta;
      return true;
    },
    index(top: number) {
      let first = 0,
        last = count;
      while (first < last) {
        const mid = (first + last) >>> 1;
        if (offset(mid + 1) <= top) first = mid + 1;
        else last = mid;
      }
      return Math.min(first, Math.max(0, count - 1));
    }
  };
}

interface Props<T> {
  anchor?: number;
  smooth: boolean;
  className: string;
  rows: readonly T[];
  children: (row: T, index: number) => ReactNode;
}

export default function WindowedList<T>({ className, rows, anchor, smooth, children }: Props<T>) {
  const count = rows.length;
  const sizes = useMemo(() => listSizes(rows.length), [rows]);
  const view = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLElement>(null);
  const browsing = useRef(false);
  const resume = useRef<number>(undefined);
  const initial = useRef(true);
  const location = useLatestRef({ anchor, smooth });
  const [range, setRange] = useState(() => ({
    start: Math.max(0, (anchor ?? 0) - 12),
    end: Math.min(count, (anchor ?? 0) + 13)
  }));
  const start = Math.min(count, range.start),
    end = Math.min(count, range.end);
  const pending = useRef(false);

  useLayoutEffect(() => {
    browsing.current = false;
    pending.current = false;
    initial.current = true;
  }, [rows]);
  const selecting = useCallback(() => {
    const selection = window.getSelection();
    return !!(selection && !selection.isCollapsed && view.current?.contains(selection.anchorNode));
  }, []);

  const updateWindow = useCallback(() => {
    const el = view.current;
    if (!el || !count || !el.clientHeight || pending.current) return;
    const h = el.clientHeight;
    const y = el.scrollTop - (top.current?.offsetTop ?? 0);
    // 两端各保留一屏。在安全区内滚动不触发 React，跨屏拖选时保留原来的文本节点。
    if (
      (start === 0 || sizes.offset(start) < y - h * 0.35) &&
      (end === count || sizes.offset(end) > y + h * 1.35)
    )
      return;
    let from = Math.max(0, sizes.index(y - h) - 2);
    let to = Math.min(count, sizes.index(y + 2 * h) + 3);
    if (selecting()) {
      from = Math.min(from, start);
      to = Math.max(to, end);
    }
    if (from !== start || to !== end) setRange({ start: from, end: to });
  }, [count, start, end, sizes, selecting]);

  const center = useCallback(
    (animate: boolean) => {
      const el = view.current;
      const index = location.current.anchor;
      if (!el || index === undefined || index >= count || browsing.current || selecting()) return;
      const row = el.querySelector<HTMLElement>("[data-anchor]");
      if (!row) {
        // 远距离跳转直接挂载目标附近，等这一批行完成测量再精确居中。
        pending.current = true;
        setRange({ start: Math.max(0, index - 12), end: Math.min(count, index + 13) });
        return;
      }
      pending.current = false;
      el.scrollTo?.({
        top: row.offsetTop + (row.offsetHeight - el.clientHeight) / 2,
        behavior: animate ? "smooth" : "instant"
      });
    },
    [count, location, selecting]
  );

  useLayoutEffect(() => {
    const el = view.current,
      before = top.current,
      after = bottom.current;
    if (!el || !before || !after) return;
    const measure = () => {
      const y = el.scrollTop - before.offsetTop;
      const pinned = sizes.index(y);
      const old = sizes.offset(pinned);
      let changed = false;
      for (let i = start; i < end; i++) {
        const row = el.children[i - start + 1] as HTMLElement;
        if (sizes.measure(i, row.offsetHeight)) changed = true;
      }
      before.style.height = sizes.offset(start) + "px";
      after.style.height = sizes.offset(count) - sizes.offset(end) + "px";
      // 新挂载的上方行高度与估计值不同，保留原来可见的第一行和行内像素偏移。
      if (changed && !pending.current && y >= 0) {
        const correction = sizes.offset(pinned) - old;
        if (correction) el.scrollTop += correction;
      }
    };
    measure();
    if (pending.current) center(false);
    let first = true;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!first) {
              measure();
              center(false);
            }
            first = false;
            updateWindow();
          })
        : undefined;
    observer?.observe(el);
    for (let i = start; i < end; i++) observer?.observe(el.children[i - start + 1]!);
    return () => observer?.disconnect();
  }, [center, count, end, sizes, start, updateWindow]);

  useLayoutEffect(() => {
    center(!initial.current && smooth);
    initial.current = false;
  }, [anchor, sizes, center, smooth]);

  const browse = () => {
    const el = view.current;
    if (el && !browsing.current) el.scrollTo?.({ top: el.scrollTop, behavior: "instant" });
    browsing.current = true;
    pending.current = false;
    window.clearTimeout(resume.current);
    resume.current = window.setTimeout(() => {
      browsing.current = false;
      center(location.current.smooth);
    }, 3000);
  };
  useEffect(() => () => window.clearTimeout(resume.current), [rows]);

  return (
    <div
      ref={view}
      className={className}
      tabIndex={0}
      aria-label="歌词列表"
      onWheel={browse}
      onTouchMove={browse}
      onPointerDown={browse}
      onScroll={updateWindow}
      onKeyDown={(event) => {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key))
          browse();
      }}>
      <i ref={top} style={{ display: "block" }} aria-hidden="true" />
      {rows.slice(start, end).map((row, i) => children(row, start + i))}
      <i ref={bottom} style={{ display: "block" }} aria-hidden="true" />
    </div>
  );
}
