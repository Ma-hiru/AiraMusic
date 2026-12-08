import { BinarySearch } from "@/common/utils/binary-search";
import { TimeManager } from "@/common/components/display/lyric/time-manager";
import { extendLyric, type LyricLineExtended } from "@/common/components/display/lyric/utils";

export interface FlowLine {
  index: number;
  side: "left" | "right";
  line: LyricLineExtended;
}

interface Overlap {
  endTime: number;
  lines: FlowLine[];
  startTime: number;
}

export interface FlowScene {
  lead?: FlowLine;
  next?: FlowLine;
  credit?: FlowLine;
  active: FlowLine[];
  current?: FlowLine;
  previous?: FlowLine;
  wait?: { label: string; endTime: number; startTime: number };
}

const isVocal = ({ line }: FlowLine) =>
  !line.wait && !line.embeds && !line.isBlank && line.words.some((word) => word.word.trim());

const isSupportingLine = (line: LyricLineExtended) =>
  Boolean(line.isBG || line.isBackChorus || line.isDuet);

const isActiveAt = ({ line }: FlowLine, time: number) =>
  line.startTime <= time && time < line.endTime;

function buildOverlaps(vocals: FlowLine[]): Overlap[] {
  const groups: Overlap[] = [];
  for (const row of vocals) {
    const { endTime, startTime } = row.line;
    const group = groups.at(-1);
    if (!group || startTime >= group.endTime) {
      groups.push({ startTime, endTime, lines: [row] });
    } else {
      group.lines.push(row);
      group.endTime = Math.max(group.endTime, endTime);
    }
  }

  for (const group of groups) {
    if (group.lines.length < 2 || group.lines.some((row) => isSupportingLine(row.line))) continue;
    // 没有声部标记的并唱也在读入时分配左右。歌手跟着自己的行移动，位置不会因上下顺序改变。
    let leftEndsAt = Number.NEGATIVE_INFINITY;
    for (const row of group.lines) {
      if (row.line.startTime < leftEndsAt) row.side = "right";
      else leftEndsAt = row.line.endTime;
    }
  }
  return groups;
}

export function createFlowTimeline(
  lyric: Optional<Pick<NeteaseLyricModel, "data" | "embeds" | "duration">>
) {
  const lines = extendLyric(lyric?.data ?? [], lyric?.embeds, lyric?.duration);
  // 和经典视图使用同一时钟。接唱额外索引重叠区间，跨过多句短词的长音也不会掉出可见集合。
  const timeManager = new TimeManager(lines);
  const rows = lines.map<FlowLine>((line, index) => ({
    line,
    index,
    side: isSupportingLine(line) ? "right" : "left"
  }));
  const vocals = rows.filter(isVocal);
  const byEnding = vocals.toSorted((a, b) => a.line.endTime - b.line.endTime || a.index - b.index);
  const groups = buildOverlaps(vocals);
  const credits = rows.filter(({ line }) => line.embeds);
  const edges = [
    ...new Set(lines.flatMap((line) => [line.startTime, line.endTime + Number(!!line.embeds)]))
  ].sort((a, b) => a - b);

  const edgeAt = () => {
    const time = timeManager.getCurrentTime();
    return BinarySearch.findLastByMonotonicPredicate(edges, (edge) => edge <= time);
  };

  const readScene = (): FlowScene => {
    const time = timeManager.getCurrentTime();
    const groupIndex = BinarySearch.findLastByMonotonicPredicate(
      groups,
      (group) => group.startTime <= time
    );
    const group = groups[groupIndex];
    const active =
      group && time < group.endTime ? group.lines.filter((row) => isActiveAt(row, time)) : [];
    const endedIndex = BinarySearch.findLastByMonotonicPredicate(
      byEnding,
      (row) => row.line.endTime <= time
    );
    const lastEnded = byEnding[endedIndex];
    const nextIndex = BinarySearch.findFirstByMonotonicPredicate(
      vocals,
      (row) => row.line.startTime > time
    );
    const next = vocals[nextIndex];

    if (active.length) {
      // 上下顺序只取决于起唱时间，大字号与进度轨频谱始终归当前主唱。
      const lead = active.find((row) => row.side === "left") ?? active[0];
      return { active, lead, next, current: active[0], previous: lastEnded };
    }

    const credit =
      credits[
        BinarySearch.findLastByMonotonicPredicate(credits, (row) => row.line.startTime <= time)
      ];
    // 制作信息的结束字段是包含端点的毫秒值。相邻两张之间即使读到小数毫秒，也要接续显示。
    if (credit && time < credit.line.endTime + 1) {
      return { active, credit, next, previous: lastEnded };
    }

    const wait = timeManager
      .getCurrentLineIndex()
      .flatMap((index) => rows[index] ?? [])
      .find((row) => row.line.wait && row.line.endTime + 1 > time);
    if (wait) {
      const { endTime, startTime } = wait.line;
      return {
        active,
        previous: lastEnded,
        next,
        wait: { startTime, endTime, label: lastEnded ? "间奏" : "前奏" }
      };
    }

    if (next && (!lastEnded || next.line.startTime - lastEnded.line.endTime >= 5000)) {
      return {
        active,
        previous: lastEnded,
        next,
        wait: {
          startTime: lastEnded?.line.endTime ?? 0,
          endTime: next.line.startTime,
          label: lastEnded ? "间奏" : "前奏"
        }
      };
    }

    // 短空拍停在刚唱完的句子，不重复生成一份历史行。
    return { active, current: lastEnded, previous: byEnding[endedIndex - 1], next };
  };

  return { lines, rows, timeManager, edgeAt, readScene };
}
