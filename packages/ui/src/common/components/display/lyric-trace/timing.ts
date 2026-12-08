import type { LyricLineExtended } from "@/common/components/display/lyric/utils";

export interface TraceScene {
  count: number;
  endTime: number;
  startTime: number;
}

const isVocal = (line: LyricLineExtended) =>
  !line.wait && !line.embeds && !line.isBlank && line.words.some((word) => word.word.trim());

/** 只给装饰画布读取当前声部范围；文字排版与逐词进度仍由 LyricFlow 管理。 */
export function resolveTraceScene(
  lines: readonly LyricLineExtended[],
  time: number
): undefined | TraceScene {
  const active = lines.filter(
    (line) => isVocal(line) && line.startTime <= time && time < line.endTime
  );
  if (active.length === 0) return undefined;
  return {
    count: active.length,
    startTime: Math.min(...active.map((line) => line.startTime)),
    endTime: Math.max(...active.map((line) => line.endTime))
  };
}
