import { useRef, useState, useEffect, type RefObject } from "react";
import { useUpdate } from "@/common/hooks/use-update";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useWindowVisible } from "@/common/hooks/use-window-visible";

export type MarqueeOpts = {
  /** 像素/秒，默认 28 */
  speed?: number;
  /** 悬停时是否暂停 */
  pauseOnHover?: boolean;
  /** 初次开始前的停留时长（ms） */
  gapDuration?: number;
  /** 是否暂停 */
  pause?: boolean;
  /** 是否禁用 */
  disable?: boolean;
};

/** 与 GPUI 的 period 对齐。第二份内容到达原点时复位，两帧的画面相同。 */
export function marqueeCycle(length: number, width: number, speed: number, hold: number) {
  if (width <= 0 || length <= width + 2 || !Number.isFinite(speed) || speed <= 0) return;
  const distance = length + Math.min(28, width / 4);
  return {
    distance,
    delay: Math.max(0, hold),
    duration: (distance * 1000) / speed,
    frames: [
      { transform: "translate3d(0,0,0)" },
      { transform: "translate3d(-" + distance + "px,0,0)" }
    ]
  };
}

/**
 * 跑马灯：对容器内第一个子元素做 translateX 动画。
 *
 * 要求容器 overflow-hidden、内容包裹在单个行内块子元素中。
 * 动画用 WAAPI 交给合成器执行，没有逐帧 JS 开销；内容放得下时不启动。
 * 尺寸或内容变化由 ResizeObserver 触发重建（observe 时会立即回调一次，无需手动初始化）。
 */
export function useMarquee(containerRef: RefObject<Nullable<HTMLElement>>, opts: MarqueeOpts = {}) {
  const { pause, disable, speed = 28, gapDuration = 2000, pauseOnHover = true } = opts;
  const [distance, setDistance] = useState(0);
  // 停用会销毁测量器。清掉上一次宽度，重新启用后要等原件重新测量才挂副本。
  if (disable && distance !== 0) setDistance(0);
  const animationRef = useRef<Nullable<Animation>>(null);
  const hoveringRef = useRef(false);
  const visible = useWindowVisible();
  const pauseRef = useLatestRef(pause || !visible);
  const update = useUpdate();

  useEffect(() => {
    if (disable) return; // 禁用时停止动画

    const container = containerRef.current;
    const inner = container?.firstElementChild;
    const content = inner?.firstElementChild;
    if (!container || !(inner instanceof HTMLElement) || !(content instanceof HTMLElement)) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    const rebuild = () => {
      animationRef.current?.cancel();
      animationRef.current = null;
      // 只量原件。副本使用绝对定位，不能把它计入下一轮的宽度。
      const cycle =
        !reduce?.matches &&
        marqueeCycle(content.offsetWidth, container.clientWidth, speed, gapDuration);
      if (!cycle) {
        setDistance(0);
        return;
      }
      setDistance(cycle.distance);
      animationRef.current = inner.animate(cycle.frames, {
        duration: cycle.duration,
        delay: cycle.delay,
        iterations: Infinity,
        easing: "linear"
      });
      if (hoveringRef.current || pauseRef.current) animationRef.current.pause();
    };
    const observer = new ResizeObserver(rebuild);
    const changes = new MutationObserver(rebuild);
    changes.observe(content, { childList: true, characterData: true, subtree: true });
    observer.observe(container);
    observer.observe(content);
    reduce?.addEventListener?.("change", rebuild);

    return () => {
      reduce?.removeEventListener?.("change", rebuild);
      changes.disconnect();
      observer.disconnect();
      animationRef.current?.cancel();
      animationRef.current = null;
    };
  }, [containerRef, speed, pauseOnHover, gapDuration, update.count, disable, pauseRef]);

  useEffect(() => {
    if (disable || !pauseOnHover) return;
    const container = containerRef.current;
    if (!container) return;

    const onMouseEnter = () => {
      hoveringRef.current = true;
      animationRef.current?.pause();
    };
    const onMouseLeave = () => {
      hoveringRef.current = false;
      !pauseRef.current && animationRef.current?.play();
    };
    container.addEventListener("mouseenter", onMouseEnter);
    container.addEventListener("mouseleave", onMouseLeave);
    return () => {
      container.removeEventListener("mouseenter", onMouseEnter);
      container.removeEventListener("mouseleave", onMouseLeave);
      hoveringRef.current = false;
    };
  }, [containerRef, disable, pauseOnHover, pauseRef]);

  useEffect(() => {
    if (disable) return; // 禁用时停止动画
    if (visible && !pause && !hoveringRef.current) {
      animationRef.current?.play();
    } else {
      animationRef.current?.pause();
    }
  }, [disable, pause, visible]);

  return {
    distance: disable ? 0 : distance,
    update
  };
}
