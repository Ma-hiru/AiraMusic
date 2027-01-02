import { useMemo, useState, useEffect } from "react";
import { Log } from "@/common/lib/log";
import { MpvSpectrum } from "@/common/player/mpv";
import type { SpectrumOptions } from "@mahiru/player/api";

/** 当前窗口可见且需要绘制时才占用一个 Observer，不经过控制窗口转发采样帧。 */
export function useSpectrumHandle(enabled: boolean, options: Partial<SpectrumOptions> = {}) {
  const { fpsLimit = 60, numBands = 64, fftSize = 2048, withPeaks = false } = options;
  // Web 端的 0 表示无限制，原生端的订阅上限是 120 FPS。
  const fps = fpsLimit > 0 ? Math.min(120, Math.max(1, Math.round(fpsLimit))) : 120;
  const [isReady, setReady] = useState(false);
  const spectrumData = useMemo(
    () => ({
      bands: new Float32Array(numBands),
      peaks: withPeaks ? new Float32Array(numBands) : undefined
    }),
    [numBands, withPeaks]
  );

  // 底栏和播放页使用不同柱数。更换配置只替换订阅，复用同一条只读连接，
  // 避免关闭旧 socket 和新建 socket 在同一帧重叠。隐藏或暂停时才释放连接。
  const stream = useMemo(() => (enabled ? new MpvSpectrum() : null), [enabled]);
  useEffect(() => {
    if (!stream) return;
    return () => stream.close();
  }, [stream]);

  useEffect(() => {
    if (!stream) return;
    let active = true;
    // 画布每帧读取同一组数组，只在配置变化时分配。带峰值时原生帧按柱高、峰值交错。
    const offFrame = stream.on("spectrum", ({ data }) => {
      const { bands, peaks } = spectrumData;
      if (data.length !== numBands * (peaks ? 2 : 1)) return;
      if (!peaks) return bands.set(data);
      for (let i = 0; i < numBands; i++) {
        bands[i] = data[i * 2]!;
        peaks[i] = data[i * 2 + 1]!;
      }
    });
    const offDisconnect = stream.on("disconnect", () => setReady(false));
    void stream.subscribe({ spectrum: { fftSize, numBands, withPeaks, fpsLimit: fps } }).then(
      () => {
        if (active) setReady(true);
      },
      (error) => {
        if (!active) return;
        stream.close();
        Log.warn("MpvSpectrum", "订阅频谱失败", error);
      }
    );
    return () => {
      active = false;
      offFrame();
      offDisconnect();
      setReady(false);
      spectrumData.bands.fill(0);
      spectrumData.peaks?.fill(0);
    };
  }, [stream, fftSize, numBands, withPeaks, fps, spectrumData]);

  return { spectrumData, isReady };
}
