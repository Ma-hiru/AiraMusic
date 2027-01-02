import { useRef, useState, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import SpectrumWorker from "@/worker/spectrum.ts?worker";
import type RendererPlayerAudio from "@/common/player/audio";

export interface SpectrumData {
  bands: Float32Array;
  peaks?: Float32Array;
}

export type SpectrumOptions = {
  fftSize?: number;
  numBands?: number;
  withPeaks?: boolean;
  /** 频谱分析与绘制的帧率上限，0/undefined 表示不限制 */
  fpsLimit?: number;
};

export function useSpectrumWorker(
  audio: Nullable<RendererPlayerAudio>,
  isPlaying: boolean,
  options: SpectrumOptions = {}
) {
  const { fpsLimit, numBands = 64, fftSize = 2048, withPeaks = false } = options;
  const workerRef = useRef<Nullable<Worker>>(null);
  const animationFrameRef = useRef<number>(0);
  const lastPostAtRef = useRef(Number.NEGATIVE_INFINITY);
  const nextPostAtRef = useRef(Number.NEGATIVE_INFINITY);
  const pendingRef = useRef(false);
  const samplesRef = useRef<Nullable<Float32Array<ArrayBuffer>>>(null);
  const [isReady, setIsReady] = useState(false);
  const spectrumData = useRef<Nullable<SpectrumData>>(null);
  if (spectrumData.current === null) {
    spectrumData.current = {
      bands: new Float32Array(numBands),
      peaks: withPeaks ? new Float32Array(numBands) : undefined
    };
  }

  const setSmoothing = useCallback((factor: number) => {
    workerRef.current?.postMessage({
      type: "setSmoothing",
      factor
    } satisfies SpectrumWorkerArgs);
  }, []);

  const reset = useCallback(() => {
    workerRef.current?.postMessage({ type: "reset" } satisfies SpectrumWorkerArgs);
  }, []);

  const propsRef = useLatestRef({
    audio,
    fpsLimit,
    isReady,
    isPlaying,
    withPeaks,
    fftSize,
    numBands
  });

  const updateSpectrum = useCallback(() => {
    const { audio, isReady, fpsLimit, isPlaying, withPeaks } = propsRef.current;
    if (!audio || !isReady || !isPlaying) return;
    const analyser = audio.context.analyser;
    const worker = workerRef.current;
    const samples = samplesRef.current;
    if (!analyser || !worker || !samples) {
      animationFrameRef.current = requestAnimationFrame(updateSpectrum);
      return;
    }
    const now = performance.now();
    if (fpsLimit && fpsLimit > 0) {
      if (now + 0.5 < nextPostAtRef.current) {
        animationFrameRef.current = requestAnimationFrame(updateSpectrum);
        return;
      }
    }
    if (pendingRef.current) {
      animationFrameRef.current = requestAnimationFrame(updateSpectrum);
      return;
    }
    analyser.getFloatTimeDomainData(samples);
    const payload = samples.slice();
    pendingRef.current = true;
    const elapsedMs = Number.isFinite(lastPostAtRef.current)
      ? now - lastPostAtRef.current
      : 1000 / (fpsLimit && fpsLimit > 0 ? fpsLimit : 60);
    lastPostAtRef.current = now;
    if (fpsLimit && fpsLimit > 0) {
      const interval = 1000 / fpsLimit;
      const next = nextPostAtRef.current + interval;
      nextPostAtRef.current = next > now ? next : now + interval;
    }
    worker.postMessage(
      {
        type: withPeaks ? "analyzeWithPeaks" : "analyze",
        data: payload,
        elapsedMs
      } satisfies SpectrumWorkerArgs,
      [payload.buffer]
    );
    animationFrameRef.current = requestAnimationFrame(updateSpectrum);
  }, [propsRef]);

  // 初始化 SpectrumWorker，随着 fftSize、numBands、withPeaks 变化而重新初始化
  useEffect(() => {
    if (!audio || !isPlaying) return;
    const analyser = audio.context.analyser;
    const audioCtx = audio.context.ctx;
    if (!analyser || !audioCtx) return;

    analyser.smoothingTimeConstant = 0;
    analyser.fftSize = fftSize;
    samplesRef.current = new Float32Array(analyser.fftSize);

    if (!workerRef.current) {
      workerRef.current = new SpectrumWorker();
      workerRef.current.addEventListener("message", (e: MessageEvent<SpectrumWorkerResult>) => {
        pendingRef.current = false;
        const data = e.data;
        if (!data) return;
        switch (data.type) {
          case "ready": {
            setIsReady(true);
            break;
          }
          case "spectrum": {
            if (!spectrumData.current) break;
            if (data.bands instanceof Float32Array) {
              const arr = spectrumData.current.bands;
              arr.set(data.bands.subarray(0, arr.length));
            }
            break;
          }
          case "spectrumWithPeaks": {
            if (data.data instanceof Float32Array) {
              if (!spectrumData.current) break;
              const d = data.data;
              const bandsArr = spectrumData.current.bands;
              const peaksArr = (spectrumData.current.peaks ||= new Float32Array(numBands));
              const pairLen = Math.min(numBands, Math.floor(d.length / 2));
              for (let i = 0; i < pairLen; i++) {
                const bandIndex = i * 2;
                bandsArr[i] = d[bandIndex] ?? 0;
                peaksArr[i] = d[bandIndex + 1] ?? 0;
              }
            }
            break;
          }
          case "error": {
            Log.error({
              raw: data.error,
              message: "spectrum worker error",
              label: "useSpectrum"
            });
            break;
          }
          default:
            break;
        }
      });
    }

    workerRef.current.postMessage({
      type: "init",
      sampleRate: audioCtx.sampleRate,
      fftSize: analyser.fftSize,
      numBands,
      withPeaks
    } satisfies SpectrumWorkerArgs);

    return () => {
      setIsReady(false);
      workerRef.current?.terminate();
      workerRef.current = null;
      pendingRef.current = false;
      lastPostAtRef.current = Number.NEGATIVE_INFINITY;
      nextPostAtRef.current = Number.NEGATIVE_INFINITY;
      samplesRef.current = null;
    };
  }, [fftSize, numBands, withPeaks, audio, isPlaying]);
  // 当 numBands 或 withPeaks 变化时，更新 spectrumData 的结构
  useEffect(() => {
    if (!spectrumData.current) return;
    if (spectrumData.current.bands.length !== numBands) {
      spectrumData.current.bands = new Float32Array(numBands);
    }
    if (withPeaks) {
      if (!spectrumData.current.peaks || spectrumData.current.peaks.length !== numBands) {
        spectrumData.current.peaks = new Float32Array(numBands);
      }
    } else {
      spectrumData.current.peaks = undefined;
    }
  }, [numBands, withPeaks]);
  // 根据 isPlaying 和 isReady 状态，启动或停止频谱数据的更新循环
  useEffect(() => {
    if (!isReady || !isPlaying) return;
    animationFrameRef.current = requestAnimationFrame(updateSpectrum);
    return () => {
      cancelAnimationFrame(animationFrameRef.current);
    };
  }, [isPlaying, isReady, updateSpectrum]);

  return {
    spectrumData,
    isReady,
    reset,
    setSmoothing
  };
}
