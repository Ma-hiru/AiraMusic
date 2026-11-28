import { useState, useEffect } from "react";
import { Log } from "@/common/lib/log";
import type { ImageColors } from "@/common/player/monet";

import type { MonetProps } from "./use-monet";

export function useMonet({ url, options }: MonetProps) {
  const maxDimension = options?.maxDimension ?? 128;
  const [result, setResult] = useState<{ url: string; size: number; colors: null | ImageColors }>();
  useEffect(() => {
    if (!url) return;
    let active = true;
    const setColors = (colors: null | ImageColors) => {
      if (active) setResult({ url, size: maxDimension, colors });
    };
    // Rust 服务缓存同一封面的并发请求。清理标记防止切歌后旧封面覆盖当前色板。
    void import("@/common/player")
      .then(({ getRendererPlayer }) => getRendererPlayer().palette(url, maxDimension))
      .then(
        (colors) => setColors(colors as ImageColors),
        (error) => {
          if (active) Log.debug("player palette", error);
          setColors(null);
        }
      );
    return () => {
      active = false;
    };
  }, [maxDimension, url]);
  const matched = Boolean(url && result?.url === url && result.size === maxDimension);
  return { colors: matched ? (result?.colors ?? null) : null, pending: Boolean(url && !matched) };
}
