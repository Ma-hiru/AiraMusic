import type { LyricRow, LyricMoment } from "@/common/lib/lyric-timeline";

interface Range {
  last: number;
  first: number;
}

/**
 * 同时进入的列、连续很短的应答共用一个阅读中心。换列由起唱驱动，
 * 不随每个尾音结束来回重算重心。字数多、折成多列时再按实际宽度收窄范围。
 */
export function planColumns(rows: LyricRow[], layout?: Uint32Array) {
  const ranges: Range[] = [];
  if (layout) {
    for (let i = 0; i < rows.length; i++) {
      const first = layout[i * 2]!;
      ranges.push(first === i ? { first, last: layout[i * 2 + 1]! } : ranges[first]!);
    }
    return ranges;
  }
  let group: Range | undefined;
  for (const { kind, line, order } of rows) {
    const first = group && rows[group.first]!.line;
    const prev = rows[order - 1]?.line;
    if (
      group &&
      kind === "vocal" &&
      rows[group.first]!.kind === "vocal" &&
      first &&
      prev &&
      order - group.first < 4 &&
      (line.startTime < first.endTime ||
        (line.startTime - first.startTime < 1550 && line.startTime - prev.endTime < 600))
    ) {
      group.last = order;
    } else group = { first: order, last: order };
    ranges.push(group);
  }
  return ranges;
}

/**
 * 两个尾音擦过的时间可能短到只占一帧。正文依然按各自时码涂色，
 * 译文在这种交接时直接承接新句，避免闪出又消失的第二行。持续并唱保留双方。
 */
export function captionRows({ active, anchor }: LyricMoment) {
  if (!anchor || anchor.kind === "credit") return [];
  if (!active.length) return [anchor];
  if (!active.includes(anchor)) return active;
  return active.filter(
    (row) =>
      row === anchor ||
      row.line.startTime === anchor.line.startTime ||
      row.line.endTime - anchor.line.startTime >= 180
  );
}
