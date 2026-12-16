import { BinarySearch } from "@/common/utils/binary-search";
import { extendLyric } from "@/common/components/display/lyric/utils";

export interface LyricRow {
  order: number;
  kind: "wait" | "vocal" | "credit";
  voice: "duet" | "main" | "backing";
  line: LyricLine & { embeds?: LyricEmbed[] };
}

export interface LyricMoment {
  anchor?: LyricRow;
  active: LyricRow[];
}

function pauseLine(startTime: number, endTime: number): LyricLine {
  const step = (endTime - startTime) / 3;
  return {
    startTime,
    endTime,
    translatedLyric: "",
    romanLyric: "",
    words: [0, 1, 2].map((i) => ({
      word: "●",
      startTime: startTime + i * step,
      endTime: i === 2 ? endTime : startTime + (i + 1) * step
    }))
  };
}

/**
 * 横卷和竖读沿同一条轴连续排版。制作信息、前奏和间奏也占位置，预读、浏览、
 * 拖动定位与播放都使用这份顺序。经典和接唱仍然使用原来的 extendLyric 结果。
 */
function arrangeRows(source: ReturnType<typeof extendLyric>) {
  const rows: LyricRow[] = [];
  let occupiedUntil = 0;
  const lines = source.filter(
    (line) => line.embeds || (!line.wait && !line.isBlank && line.words.some((w) => w.word.trim()))
  );
  for (const [i, line] of lines.entries()) {
    // 空白行不一定显式存在。使用所有声部的最晚结束时间，只在真正的空档插一次三点。
    const gap = line.startTime - occupiedUntil;
    // 不把首句开始前不足一秒的时间偏移做成一闪而过的整列。
    if (gap >= 5000 || (!rows.length && gap >= 1000)) {
      rows.push({
        order: rows.length,
        kind: "wait",
        voice: "main",
        line: pauseLine(occupiedUntil, line.startTime)
      });
    }
    if (line.embeds) {
      // 制作信息的结束毫秒在 extendLyric 中是闭区间。与首句同刻的署名保留为
      // 可回看的前一行，但不给它额外播放时间，也不让它挤占演唱声部。
      line.endTime = Math.min(line.endTime + 1, lines[i + 1]?.startTime ?? Infinity);
      line.startTime = Math.min(line.endTime, Math.max(occupiedUntil, line.startTime));
      rows.push({ order: rows.length, kind: "credit", voice: "main", line });
    } else {
      line.words.sort((a, b) => a.startTime - b.startTime);
      if (line.endTime <= line.startTime)
        line.endTime = Math.max(line.startTime + 1, line.words.at(-1)?.endTime ?? 0);
      rows.push({
        order: rows.length,
        kind: "vocal",
        voice: line.isBG ? "backing" : line.isDuet || line.isBackChorus ? "duet" : "main",
        line
      });
    }
    occupiedUntil = Math.max(occupiedUntil, line.endTime);
  }
  return rows;
}

/**
 * 把「谁在唱」和「读到哪里」分开。重叠区间按左闭右开处理，同一毫秒先退后进。
 * 指针只随起唱前进，不会因为短和声先结束而倒退到仍在延音的上一句。
 * 独立使用时间轴时按需建立索引。播放器已有 WASM 时间轴，无需保留第二份整曲快照。
 */
export function createLyricTimeline(
  lyric: Optional<Pick<NeteaseLyricModel, "data" | "embeds" | "duration">>
) {
  const rows = arrangeRows(extendLyric(lyric?.data ?? [], lyric?.embeds, lyric?.duration));

  let lookup: undefined | ((time: number) => LyricMoment);
  return {
    rows,
    at(time: number) {
      lookup ??= createLookup(rows);
      return lookup(time);
    }
  };
}

function createLookup(rows: LyricRow[]) {
  const starts = rows
    .filter(({ line }) => line.endTime > line.startTime)
    .sort((a, b) => a.line.startTime - b.line.startTime);
  const ends = starts.toSorted((a, b) => a.line.endTime - b.line.endTime);
  const active = new Set<LyricRow>();
  let entered = 0,
    left = 0,
    last = -Infinity;
  let moment: LyricMoment = { anchor: rows[0], active: [] };
  // 连续播放只消费新跨越的边界。跳转时借助前缀最大结束时间，
  // 反查仍可能在唱的列，包括跨过多个短句的长和声。
  let maxEnd = -Infinity;
  const latest = starts.map(({ line }) => (maxEnd = Math.max(maxEnd, line.endTime)));
  return (time: number) => {
    const reset = time < last || time - last > 250;
    last = time;
    if (reset) {
      const i =
        1 + BinarySearch.findLastByMonotonicPredicate(starts, (r) => r.line.startTime <= time);
      const j = 1 + BinarySearch.findLastByMonotonicPredicate(ends, (r) => r.line.endTime <= time);
      if (i === entered && j === left) return moment;
      entered = i;
      left = j;
      active.clear();
      const first = 1 + BinarySearch.findLastByMonotonicPredicate(latest, (end) => end <= time);
      for (let k = first; k < i; k++) if (starts[k]!.line.endTime > time) active.add(starts[k]!);
    } else {
      const previous = entered + left;
      while (entered < starts.length && starts[entered]!.line.startTime <= time)
        active.add(starts[entered++]!);
      while (left < ends.length && ends[left]!.line.endTime <= time) active.delete(ends[left++]!);
      if (previous === entered + left) return moment;
    }
    moment = { anchor: starts[entered - 1] ?? rows[0], active: [...active] };
    return moment;
  };
}
