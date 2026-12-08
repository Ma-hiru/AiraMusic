import { useReducedMotion } from "motion/react";
import { memo, useRef, type FC, useMemo, useCallback, useLayoutEffect } from "react";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useThemeColor } from "@/common/hooks/use-theme-color";
import type { FlowDecorationProps } from "@/common/components/display/lyric-flow";

import { resolveTraceScene } from "./timing";

interface TraceSurface {
  width: number;
  height: number;
  context: CanvasRenderingContext2D;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const rgba = (color: number[], alpha: number) => `rgba(${color.join(",")},${alpha})`;

const TraceCanvas: FC<FlowDecorationProps> = ({ time, lines, watchTime }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const surface = useRef<TraceSurface>(null);
  const timeRef = useRef(time);
  const frame = useRef({
    time: NaN,
    drawnAt: Number.NEGATIVE_INFINITY,
    x: 0,
    y: 0,
    layers: 0,
    opacity: 0
  });
  const reducedMotion = useReducedMotion();
  const { mainColor, textColor } = useThemeColor();
  const accent = useMemo(() => mainColor.rgb().array(), [mainColor]);
  const ink = useMemo(() => textColor.rgb().array(), [textColor]);
  const scene = useMemo(() => resolveTraceScene(lines, time), [lines, time]);
  const state = useLatestRef({ scene, accent, ink, reducedMotion });

  const paint = useCallback(
    (timeMS: number, force = false) => {
      timeRef.current = timeMS;
      const target = surface.current;
      if (!target) return;

      const previous = frame.current;
      const step = timeMS - previous.time;
      const now = performance.now();
      const elapsed = now - previous.drawnAt;
      // 正常播放时用真实帧间隔限帧，播放变速仍维持 30fps；跳转与尺寸变化即时补画。
      if (!force && (step === 0 || (step > 0 && step <= 250 && elapsed + 0.5 < 1000 / 30))) return;
      const { ink, scene, accent, reducedMotion } = state.current;
      if (!force && reducedMotion) return;

      const { width, height, context } = target;
      const count = scene?.count ?? 0;
      const compact = count >= 3 && (width < 540 || height < 620);
      const progress = scene
        ? clamp((timeMS - scene.startTime) / Math.max(1, scene.endTime - scene.startTime))
        : 0;
      const blend =
        previous.opacity > 0 && !reducedMotion && step >= 0 && step <= 250
          ? 1 - Math.exp(-Math.max(16, elapsed) / 110)
          : 1;
      const opacity = previous.opacity + (Number(count > 0 && !compact) - previous.opacity) * blend;
      const x =
        previous.x + (width * (0.04 + (reducedMotion ? 0.5 : progress) * 0.9) - previous.x) * blend;
      const y =
        previous.y +
        (height * (count >= 3 ? 0.86 : count === 2 ? 0.72 : 0.62) - previous.y) * blend;
      const layers =
        previous.layers + ((count >= 3 ? 0 : count === 2 ? 1 : 3) - previous.layers) * blend;
      const seconds = (reducedMotion ? (scene?.startTime ?? 0) : timeMS) / 1000;

      frame.current = {
        time: timeMS,
        drawnAt: now,
        x,
        y,
        layers,
        opacity: opacity < 0.005 ? 0 : opacity
      };
      if (!force && previous.opacity === 0 && opacity === 0) return;
      context.clearRect(0, 0, width, height);
      if (opacity < 0.005) return;

      // 声部增减时淡入淡出外围轨迹，保留中间轨迹的连续位置。
      for (let layer = -3; layer <= 3; layer++) {
        const strength = clamp(layers + 1 - Math.abs(layer));
        if (strength < 0.005) continue;
        context.beginPath();
        for (let at = -8; at <= width + 8; at += 8) {
          const focus = Math.exp(-(((at - x) / Math.max(85, width * 0.17)) ** 2));
          const drift =
            Math.sin(at * 0.0105 + layer * 0.73 + seconds * 0.58) * (3 + Math.abs(layer) * 1.6);
          const detail =
            Math.sin(at * 0.026 - seconds * 1.65 + layer * 0.5) * focus * (8 + Math.abs(layer) * 2);
          const point = y + layer * 12 + drift + detail;
          if (at === -8) context.moveTo(at, point);
          else context.lineTo(at, point);
        }
        context.lineWidth = layer === 0 ? 1.05 : 0.7;
        context.strokeStyle =
          layer === 0
            ? rgba(accent, (0.23 + progress * 0.19) * opacity)
            : rgba(ink, 0.095 * strength * opacity);
        context.stroke();
      }

      const glow = context.createRadialGradient(x, y, 0, x, y, 29);
      glow.addColorStop(0, rgba(accent, 0.15 * opacity));
      glow.addColorStop(1, rgba(accent, 0));
      context.fillStyle = glow;
      context.fillRect(x - 29, y - 29, 58, 58);
      context.beginPath();
      context.arc(x, y, 2.4, 0, Math.PI * 2);
      context.fillStyle = rgba(ink, 0.7 * opacity);
      context.fill();
    },
    [state]
  );

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      surface.current = { width, height, context };
      paint(timeRef.current, true);
    };
    resize();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    observer?.observe(canvas);
    return () => {
      observer?.disconnect();
      surface.current = null;
    };
  }, [paint]);

  useLayoutEffect(() => watchTime(paint), [paint, watchTime]);
  useLayoutEffect(() => paint(time, true), [ink, accent, scene, time, reducedMotion, paint]);

  return <canvas ref={canvasRef} className="lyric-trace__canvas" data-count={scene?.count ?? 0} />;
};

export default memo(TraceCanvas);
