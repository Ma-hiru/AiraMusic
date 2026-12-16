import type { LyricRow } from "@/common/lib/lyric-timeline";

export interface Passage {
  first: number;
  lanes: LyricRow[][];
}

/**
 * 横卷按乐句预留轨道。真正的重叠和短间隔的交替应答都算同一段，
 * 因此即使只重叠 10ms，或一个声部先收尾，另一个也不会突然放大、换位。
 * 同一声部出现重叠也分轨，不能只按 isDuet 分成两组而丢掉第三行。
 */
export function planRibbon(rows: LyricRow[], layout?: Uint32Array) {
  if (layout) {
    // 按原始行序组装 WASM 已分配的段、轨编号，署名与间奏自然落在正确位置。
    const result: Passage[] = [];
    let part: Passage | undefined;
    for (let i = 0; i < rows.length; i++) {
      const first = layout[i * 2]!,
        lane = layout[i * 2 + 1]!;
      if (!part || part.first !== first) part = { first, lanes: [] };
      while (part.lanes.length <= lane) part.lanes.push([]);
      part.lanes[lane]!.push(rows[i]!);
      result.push(part);
    }
    return result;
  }
  const groups: LyricRow[][] = [];
  let end = -Infinity;
  for (const row of rows) {
    if (row.kind !== "vocal") continue;
    const last = groups.at(-1);
    const gap = row.line.startTime - end;
    // 长句后的停顿是调整轨数的安全边界。不能因为下一段以另一位歌手起唱，
    // 就把几十秒后的四声部提前放到当前双人段落中。
    const prev = last?.at(-1);
    const reply =
      prev &&
      prev.voice !== row.voice &&
      gap < 1100 &&
      prev.line.endTime - prev.line.startTime <= 2500 &&
      row.line.endTime - row.line.startTime <= 2500;
    if (last && (gap < 0 || reply)) last.push(row);
    else groups.push([row]);
    end = Math.max(end, row.line.endTime);
  }

  const byOrder: Passage[] = [];
  let previous: Passage | undefined;
  for (const group of groups) {
    const first = group[0]!;
    const ends: number[] = [];
    // 先求整段的最大并发数。主唱、应答优先各占固定位置，空闲槽留给和声或未标声部。
    for (const { line } of group) {
      const slot = ends.findIndex((t) => t <= line.startTime);
      ends[slot < 0 ? ends.length : slot] = line.endTime;
    }
    const voices = new Set(group.map((row) => row.voice));
    const count = Math.max(ends.length, Math.min(voices.size, 2));
    // 无主唱标记的段落也可能只有应答与背景两个声部，不能让它们都落到末轨，留下空轨。
    const primary = voices.has("main") ? "main" : voices.has("duet") ? "duet" : "backing";
    // 连续同轨的段落共用一条时间轴；不按行重建 DOM，拖动也能跨过句界。
    const passage: Passage =
      previous && previous.lanes.length === count
        ? previous
        : { first: first.order, lanes: Array.from({ length: count }, () => []) };
    const { lanes } = passage;
    for (const row of group) {
      const free = (lane: LyricRow[]) =>
        !lane.length || lane.at(-1)!.line.endTime <= row.line.startTime;
      const preferred = row.voice === primary ? 0 : row.voice === "duet" ? 1 : count - 1;
      const lane = lanes[preferred];
      const target = lane && free(lane) ? lane : lanes.find(free)!;
      target.push(row);
      byOrder[row.order] = passage;
    }
    previous = passage;
  }
  // 间奏和开头署名跟下一段共用主轨，直到末尾才沿用上一段。它们不能参与
  // 并发声部计数，否则进入双人合唱时会整轨重挂载，署名和预读的首句一起跳走。
  let following = previous ?? { first: 0, lanes: [[]] };
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.kind === "vocal") following = byOrder[i]!;
    else {
      byOrder[i] = following;
      following.lanes[0]!.push(row);
    }
  }
  for (const part of new Set(byOrder)) part.lanes[0]!.sort((a, b) => a.order - b.order);
  return byOrder;
}
