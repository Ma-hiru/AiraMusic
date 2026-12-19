import { useRef, useLayoutEffect, type PropsWithChildren } from "react";

interface FlowTextProps extends PropsWithChildren {
  fit?: "lead" | "voice";
  scaleDuration?: number;
}

export default function FlowText({ fit, children, scaleDuration }: FlowTextProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const previousSize = useRef<number>(undefined);
  const scale = useRef<Animation>(undefined);

  useLayoutEffect(() => {
    const view = viewport.current;
    const text = content.current;
    const stageView = view?.closest<HTMLElement>(".lyric-flow__stage");
    if (!view || !text || !stageView) return;

    // 外层只做位移动画。这里把实际在屏幕上的字号连续缩到新字号，接续尚未完成的缩放。
    const visualScale =
      scale.current && text.offsetWidth ? text.getBoundingClientRect().width / text.offsetWidth : 1;
    scale.current?.cancel();
    scale.current = undefined;
    const resize = () => {
      text.style.removeProperty("font-size");
      const preferred = parseFloat(getComputedStyle(view).fontSize);
      if (!fit || !Number.isFinite(preferred) || stageView.clientHeight <= 0) return preferred;

      // 主唱的可用高度和声部数量无关。多种译文过长时先找可读字号，再由整个舞台统一滚动。
      const height = stageView.clientHeight * (fit === "lead" ? 0.52 : 0.32);
      if (text.offsetHeight <= height) return preferred;
      let low = Math.min(Math.floor(preferred), 16);
      let high = Math.floor(preferred) - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        text.style.fontSize = `${middle}px`;
        if (text.offsetHeight <= height) low = middle;
        else high = middle - 1;
      }
      text.style.fontSize = `${low}px`;
      return low;
    };

    // ResizeObserver 首次通知及二分调整字号引起的自身尺寸变化，不再触发第二轮试排。
    let width = 0,
      height = 0,
      stageWidth = 0,
      stageHeight = 0;
    const fitOnce = () => {
      const size = resize();
      width = text.offsetWidth;
      height = text.offsetHeight;
      stageWidth = stageView.clientWidth;
      stageHeight = stageView.clientHeight;
      return size;
    };
    const size = fitOnce();
    const oldSize = previousSize.current;
    previousSize.current = size;
    if (scaleDuration && oldSize && size && text.animate) {
      const ratio = (oldSize * visualScale) / size;
      if (Math.abs(1 - ratio) > 0.025) {
        scale.current = text.animate(
          [{ transform: `scale(${ratio})` }, { transform: "scale(1)" }],
          { duration: scaleDuration, easing: "cubic-bezier(.29,.16,.22,1)" }
        );
      }
    }

    let frame: number | undefined;
    // 翻译开关和窗口尺寸在变更后测量。音频帧只刷新字色与进度，不会经过这里。
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (
              frame !== undefined ||
              (width === text.offsetWidth &&
                height === text.offsetHeight &&
                stageWidth === stageView.clientWidth &&
                stageHeight === stageView.clientHeight)
            )
              return;
            frame = requestAnimationFrame(() => {
              frame = undefined;
              previousSize.current = fitOnce();
            });
          })
        : undefined;
    observer?.observe(stageView);
    observer?.observe(text);
    return () => {
      observer?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [fit, scaleDuration]);

  useLayoutEffect(() => () => scale.current?.cancel(), []);

  return (
    <div ref={viewport} className="lyric-flow__viewport">
      <div ref={content} className="lyric-flow__fit">
        {children}
      </div>
    </div>
  );
}
