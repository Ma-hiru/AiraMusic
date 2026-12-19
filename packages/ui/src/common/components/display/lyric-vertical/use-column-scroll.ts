import { useReducedMotion } from "motion/react";
import { useRef, useLayoutEffect } from "react";

interface ColumnPosition {
  seek: number;
  order: number;
  offset: number;
  target: number;
}

export function useColumnScroll(
  first: number,
  last: number,
  oldest: number,
  current: number,
  windowStart: number,
  columnCount: number,
  seekId: number,
  setPadding: (padding: number) => void
) {
  const view = useRef<HTMLDivElement>(null);
  const previous = useRef<ColumnPosition>(undefined);
  const movement = useRef<Animation>(undefined);
  useLayoutEffect(
    () => () => {
      movement.current?.cancel();
      movement.current = undefined;
    },
    []
  );
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const el = view.current;
    const track = el?.firstElementChild;
    if (!el || !(track instanceof HTMLElement)) return;
    // 首屏估算的列数可能在第一次测量后修正。反向排列会让保留列整体移动，
    // 即便首列编号不变，也需要在新窗口提交后重新定位。
    const get = (order: number) =>
      order < windowStart || order >= windowStart + columnCount
        ? undefined
        : (track.children[order - windowStart] as HTMLElement);
    const align = (smooth = false) => {
      const a = get(first),
        b = get(last),
        focus = get(current);
      if (!a || !b || !focus) return;
      const width = el.clientWidth;
      const pitch = parseFloat(getComputedStyle(a).minWidth);
      // 按最窄单列估算半屏，额外保留三列供组内应答与滚动交接。长句折列不增加挂载量。
      if (width && pitch > 0)
        setPadding(Math.min(14, Math.max(5, Math.ceil(width / (pitch * 2)) + 3)));
      const right = a.offsetLeft + a.offsetWidth;
      const left = b.offsetLeft;
      const offset = focus.offsetLeft;
      const preferred =
        right - left > width * 0.78 ? offset + focus.offsetWidth / 2 : (left + right) / 2;
      // 跨组延音仍在右侧。优先沿用整组的阅读中心，只在活跃列将进入两侧
      // 遮罩时移动。跨度超出净宽时平分余量，至少保留最新一列。
      const sustained = get(oldest) ?? focus;
      const edge = sustained.offsetLeft + sustained.offsetWidth;
      const center =
        edge - offset <= width * 0.8
          ? Math.max(edge - width * 0.4, Math.min(preferred, offset + width * 0.4))
          : Math.min((edge + offset) / 2, offset + width * 0.46);
      const target = Math.max(0, Math.min(center - width / 2, track.offsetWidth - width));
      const old = previous.current;
      const retained = old && get(old.order);
      const shift = retained && old ? retained.offsetLeft - old.offset : 0;
      previous.current = { order: current, offset, seek: seekId, target };
      if (smooth && old && retained && !shift && old.target === target) return;

      // 先一次性提交最终滚动位置，再把旧列的视觉偏移交给合成动画消化。
      // 快速切列时取仍在屏幕上的位移，换窗时再扣除保留列的位置变化。
      const animation = movement.current;
      const residual =
        animation?.playState === "running" || animation?.pending
          ? new DOMMatrixReadOnly(getComputedStyle(track).transform.replace("none", "")).m41
          : 0;
      const distance = target - (old?.target ?? el.scrollLeft) - shift + residual;
      animation?.cancel();
      movement.current = undefined;
      el.scrollLeft = target;
      if (!smooth || !retained || Math.abs(distance) < 1 || !track.animate) return;
      // 跨组长音结束时，下一句可能只隔百毫秒。大跨度移动要尽早让新列离开遮罩。
      const next = track.animate(
        [{ transform: "translateX(" + distance + "px)" }, { transform: "translateX(0)" }],
        {
          duration: Math.min(630, 235 + Math.abs(distance) * 0.92),
          easing:
            Math.abs(distance) > width * 0.3
              ? "cubic-bezier(.25,.45,.36,1)"
              : "cubic-bezier(0.33333333,0,0.66666667,1)"
        }
      );
      movement.current = next;
      next.onfinish = () => {
        if (movement.current === next) movement.current = undefined;
      };
    };
    align(!reduced && previous.current?.seek === seekId);
    let initial = true;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!initial) align();
            initial = false;
          })
        : undefined;
    observer?.observe(el);
    observer?.observe(track);
    return () => observer?.disconnect();
  }, [first, last, oldest, current, windowStart, columnCount, seekId, reduced, setPadding]);
  return view;
}
