import { clamp } from "lodash-es";
import { NeteaseServicesTrack } from "@/common/netease/services";

/** 复用副歌缓存，为 ui 与 AppKit 上的进度条提供相同的 0–100 标记。 */
export async function loadTrackChorusPositions(
  trackId: number,
  duration: number,
  signal?: AbortSignal
): Promise<number[]> {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const response = await NeteaseServicesTrack.chorus(trackId, signal);
  return response.chorus.map(({ startTime }) => {
    const percent = (startTime / duration) * 100;
    return Number.isFinite(percent) ? Math.floor(clamp(percent, 0, 100)) : 0;
  });
}
