export interface RibbonWord {
  end: number;
  left: number;
  right: number;
  start: number;
}

/**
 * 字宽包含注音、空格和拉丁文。用同一组单调的 时间 ↔ 像素 锚点处理播放和反向拖动，
 * 不用字符数估算位置。相连两个词的公共时间点取间距中点，换句时不会跳过标点间距。
 */
export function createRibbonMetrics(words: readonly RibbonWord[]) {
  const points: { x: number; time: number }[] = [];
  const add = (time: number, x: number) => {
    if (!Number.isFinite(time) || !Number.isFinite(x)) return;
    const last = points.at(-1);
    if (last && (time < last.time || x < last.x)) return;
    if (last && time === last.time) last.x = (last.x + x) / 2;
    else points.push({ time, x });
  };
  for (const word of words) {
    add(word.start, word.left);
    add(word.end, word.right);
  }
  function interpolate(value: number, from: "x" | "time", to: "x" | "time") {
    if (!points.length) return 0;
    let low = 0,
      high = points.length - 1;
    if (value <= points[low]![from]) return points[low]![to];
    if (value >= points[high]![from]) return points[high]![to];
    while (high - low > 1) {
      const mid = (high + low) >> 1;
      if (points[mid]![from] < value) low = mid;
      else high = mid;
    }
    const a = points[low]!,
      b = points[high]!;
    const ratio = (value - a[from]) / (b[from] - a[from] || 1);
    return a[to] + (b[to] - a[to]) * ratio;
  }
  const position = (time: number) => interpolate(time, "time", "x");
  // 连续短词或歌词间只隔几毫秒时，不能在一帧内滚完整段间距。
  // 在读点两侧做对称采样，只平滑位移，不改逐词涂色和反向拖动所用的原始时间。
  function follow(time: number) {
    let total = 0;
    for (let i = -4; i <= 4; i++) total += position(time + i * 24) * (5 - Math.abs(i));
    return total / 25;
  }
  // 同一批单调锚点只在字框变化时上传。手势仍在本地进行双向插值，
  // 逐帧跟随则由 WASM 使用相同时间和像素值计算，避免两个方向各自修正间距。
  const anchors = new Float64Array(points.length * 2);
  for (let i = 0; i < points.length; i++) {
    anchors[2 * i] = points[i]!.time;
    anchors[2 * i + 1] = points[i]!.x;
  }
  return {
    anchors,
    position,
    follow,
    timeAt: (x: number) => interpolate(x, "x", "time")
  };
}
