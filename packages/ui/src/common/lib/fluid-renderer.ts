import { FluidRenderer as WasmFluidRenderer } from "@mahiru/wasm";

import { watchPlayerFrames } from "./player-frames";

// 限制最后一遍全屏调色的像素量，保持场景比例。歌词和其他 UI 仍按原分辨率绘制。
const MAX_OUTPUT_PIXELS = 1920 * 1080;

export function fluidMotionFps(speed: number) {
  if (speed <= 0.2) return 24;
  if (speed <= 0.4) return 30;
  if (speed <= 0.6) return 45;
  return 60;
}

export interface FluidRendererOptions {
  /** 封面预滤波参数；场景合成后的模糊由低分辨率 GPU 管线处理 */
  blur: number;
  speed: number;
  saturate: number;
  brightness: number;
  /** 帧率上限，默认 60 */
  fps?: number;
  /** 最终 CSS 不透明度，用于补偿输出抖动幅度 */
  opacity?: number;
  textureSize?: number;
  fadeDuration?: number;
  maxPixelRatio?: number;
  /** 初始化、上传、绘制失败或上下文丢失时回退到 CSS */
  onContextLost?: NormalFunc;
}

/** Rust/WASM 负责烘焙、WebGL 与动画状态，这里只适配浏览器生命周期。 */
export class FluidRenderer {
  private renderer: WasmFluidRenderer;
  private unsubscribe?: () => void;
  private disposed = false;
  private lastSizeCheck = -Infinity;
  private width = 1;
  private height = 1;
  private paused = false;
  private suspended = false;
  private hasImage = false;
  private fadeUntil = 0;
  private nextFrame = 0;
  private interval: number;
  private readonly maxFps: number;
  private resizeObserver?: ResizeObserver;

  constructor(
    private canvas: HTMLCanvasElement,
    private options: FluidRendererOptions
  ) {
    this.maxFps = Math.max(1, Math.min(60, options.fps ?? 60));
    this.interval = 1000 / Math.min(this.maxFps, fluidMotionFps(options.speed));
    this.renderer = new WasmFluidRenderer(canvas, {
      blur: options.blur,
      saturate: options.saturate,
      brightness: options.brightness,
      speed: options.speed,
      opacity: options.opacity ?? 1,
      // 在跨 WASM 边界之前统一调度，避免高刷屏上两次限帧。
      fps: 0,
      fadeDuration: options.fadeDuration ?? 800,
      textureSize: options.textureSize ?? 512
    });
    canvas.addEventListener("webglcontextlost", this.handleContextLost);
    window.addEventListener("resize", this.handleResize);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(this.handleResize);
      this.resizeObserver.observe(canvas);
    }
    this.requestFrame();
  }

  setImage(image: HTMLImageElement) {
    if (this.disposed) return;
    try {
      const now = performance.now();
      this.renderer.setImage(image, now);
      if (this.hasImage) this.fadeUntil = now + (this.options.fadeDuration ?? 800);
      this.hasImage = true;
      this.requestFrame();
    } catch {
      this.fail();
    }
  }

  setSuspended(suspended: boolean) {
    if (this.disposed || this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) this.stop();
    else this.handleResize();
  }

  setPaused(paused: boolean) {
    if (this.disposed) return;
    this.paused = paused;
    this.renderer.setPaused(paused);
    this.requestFrame();
  }

  setSpeed(speed: number) {
    if (this.disposed) return;
    this.interval = 1000 / Math.min(this.maxFps, fluidMotionFps(speed));
    this.renderer.setSpeed(speed);
    if (!this.paused) this.requestFrame();
  }

  setOpacity(opacity: number) {
    if (this.disposed) return;
    this.renderer.setOpacity(opacity);
    this.requestFrame();
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    window.removeEventListener("resize", this.handleResize);
    this.resizeObserver?.disconnect();
    // destroy 释放 GPU 对象，free 释放 wasm 结构体；StrictMode 可复用 canvas。
    this.renderer.destroy();
    this.renderer.free();
  }

  private fail() {
    this.destroy();
    this.options.onContextLost?.();
  }

  private handleContextLost = (event: Event) => {
    event.preventDefault();
    this.fail();
  };

  private requestFrame() {
    if (this.disposed || this.suspended) return;
    this.nextFrame = 0;
    this.unsubscribe ??= watchPlayerFrames(this.tick);
  }

  private stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private handleResize = () => {
    if (this.disposed) return;
    this.lastSizeCheck = -Infinity;
    this.requestFrame();
  };

  private tick = (now: number) => {
    if (this.disposed || this.suspended || now + 0.5 < this.nextFrame) return;
    // 累加截止时间，避免 144 Hz 等非整数倍刷新率下持续损失帧率。
    // 换图沿用完整帧率，漂移相位和淡入进度仍由实际时间推进。
    const interval = now < this.fadeUntil ? 1000 / this.maxFps : this.interval;
    this.nextFrame = (now - this.nextFrame >= interval ? now : this.nextFrame) + interval;
    try {
      // 限制布局读取频率；缩放只更新画布尺寸，不重新烘焙封面。
      if (
        this.lastSizeCheck === -Infinity ||
        (!this.resizeObserver && now - this.lastSizeCheck >= 150)
      ) {
        this.lastSizeCheck = now;
        const width = Math.max(1, this.canvas.clientWidth);
        const height = Math.max(1, this.canvas.clientHeight);
        const ratio = Math.min(
          window.devicePixelRatio || 1,
          this.options.maxPixelRatio ?? 1.25,
          Math.sqrt(MAX_OUTPUT_PIXELS / (width * height))
        );
        this.width = Math.max(1, Math.round(width * ratio));
        this.height = Math.max(1, Math.round(height * ratio));
      }
      // 静止后连 rAF 空轮询也停止；换图、缩放或恢复动画再唤醒。
      if (!this.renderer.render(now, this.width, this.height)) {
        this.stop();
      }
    } catch {
      this.fail();
    }
  };
}
