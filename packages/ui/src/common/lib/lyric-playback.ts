import type { LyricEngine, planLyricLayout } from "@mahiru/wasm";

import type { LyricRow } from "./lyric-timeline";

const modes = { flow: 0, ribbon: 1, vertical: 2 };
const kinds = { vocal: 0, credit: 1, wait: 2, blank: 3 };
const voices = { main: 0, duet: 1, backing: 2 };
const header = 8;
const wordSize = 5;
type Mode = keyof typeof modes;
type InputRow = { kind: keyof typeof kinds } & Pick<LyricRow, "line" | "voice">;
type Native = { LyricEngine: typeof LyricEngine; planLyricLayout: typeof planLyricLayout };
let native: Native | undefined;

// 主窗口等待 wasm 初始化后再装载播放器。独立渲染组件时可以只使用 JS 时间轴，
// 不在模块求值或组件渲染中异步初始化第二份 wasm 实例。
export function installLyricEngine(bindings: Native) {
  native = bindings;
}

export interface SceneIndex {
  next: number;
  wait: number;
  prior: number;
  anchor: number;
  credit: number;
  active: number[];
  previous: number;
}

type PaintWord = (index: number, fill: number, singing: boolean, rise: number) => void;
export type WatchWords = (line: LyricLine, paint: PaintWord) => () => void;
type Lane = { anchors: Float64Array; move: (time: number, x?: number) => void };

export function createLyricPlayback(mode: Mode, rows: readonly InputRow[]) {
  const bindings = native;
  const lines = new Float64Array(rows.length * 4);
  const offsets = new Uint32Array(rows.length + 1);
  const ids = new WeakMap<LyricLine, number>();
  let capacity = 0;
  for (const { line } of rows) capacity += line.words.length;
  const tokens = new Float64Array(capacity * 4);
  let end = 0;
  for (let row = 0; row < rows.length; row++) {
    const { kind, line, voice } = rows[row]!;
    ids.set(line, row);
    const i = row * 4;
    lines[i] = line.startTime;
    lines[i + 1] = line.endTime;
    lines[i + 2] = kinds[kind];
    lines[i + 3] = voices[voice];
    offsets[row] = end;
    let index = 0;
    for (const word of line.words) {
      // 注音挂在前一个正文词上，没有独立字框，词序必须和 displayWords 一致。
      if (word.inlineNote) continue;
      tokens[end++] = word.startTime;
      tokens[end++] = word.endTime;
      tokens[end++] = row;
      tokens[end++] = index++;
    }
    if (index === 1) {
      // 接唱单词行整句亮起。竖读即使只有整句时间戳也要能连续划线。
      if (mode === "flow") end -= 4;
      else {
        tokens[end - 4] = line.startTime;
        tokens[end - 3] = line.endTime;
      }
    }
  }
  offsets[rows.length] = end;
  const layout = bindings?.planLyricLayout(modes[mode], lines);
  const mounted = new Map<number, Set<PaintWord>>();
  const lanes = new Map<number, Lane>();
  let engine: undefined | LyricEngine;
  let output: undefined | Float64Array;
  let scene: undefined | SceneIndex;
  let time = 0;
  let initialized = false;

  // DOM 新挂载、反跳或跨越较长空档时只补齐可见行，避免为整首歌生成逐词终态。
  // 同一行可能同时存在于退场动画和新场景，必须分别注销，不能相互覆盖。
  function paintRow(row: number, paint: PaintWord) {
    for (let i = offsets[row]!; i < offsets[row + 1]!; i += 4) {
      const start = tokens[i]!,
        finish = tokens[i + 1]!;
      const moving = time >= start && time < finish;
      const fraction = time < start ? 0 : moving ? (time - start) / (finish - start) : 1;
      const rise =
        mode === "flow" && moving && finish - start >= 800
          ? Math.sin(Math.PI * fraction) * -0.045
          : 0;
      paint(tokens[i + 3]!, Math.round(fraction * 1000), moving, rise);
    }
  }
  const watchWords: WatchWords = (line, paint) => {
    const id = ids.get(line);
    if (id === undefined) return () => {};
    let listeners = mounted.get(id);
    if (!listeners) mounted.set(id, (listeners = new Set()));
    listeners.add(paint);
    paintRow(id, paint);
    return () => {
      listeners.delete(paint);
      if (!listeners.size) mounted.delete(id);
    };
  };

  function registerLane(index: number, lane: Lane) {
    lanes.set(index, lane);
    engine?.setGeometry(index, lane.anchors);
    lane.move(time);
    return () => {
      if (lanes.get(index) !== lane) return;
      lanes.delete(index);
      engine?.setGeometry(index, empty);
    };
  }

  function connect() {
    // 只在布局 effect 中持有原生资源。StrictMode 重放或并发渲染放弃本次渲染时，
    // 不会遗留原生引擎。子节点的布局 effect 可能已经先提交了轨道测量结果。
    if (bindings) {
      engine = new bindings.LyricEngine(modes[mode], lines, tokens.subarray(0, end));
      for (const [index, { anchors }] of lanes) engine.setGeometry(index, anchors);
    }
    initialized = false;
    return () => {
      output = undefined;
      engine?.free();
      engine = undefined;
      initialized = false;
    };
  }

  function tick(ms: number, seek = false) {
    if (initialized && !seek && ms === time) return scene;
    const reset = !initialized || seek || ms < time || ms - time > 250;
    const before = time;
    initialized = true;
    time = ms;
    if (engine) {
      const changed = engine.tick(ms, reset);
      // 其他 WASM 模块也会分配内存。增长后旧视图会被分离，只在此时重新取一次。
      if (!output?.byteLength) output = engine.frame();
      const frame = output;
      if (changed) {
        const active: number[] = [];
        for (let i = 0; i < frame[0]!; i++) active.push(frame[header + i]!);
        scene = {
          active,
          anchor: frame[2]!,
          next: frame[3]!,
          previous: frame[4]!,
          prior: frame[5]!,
          credit: frame[6]!,
          wait: frame[7]!
        };
      }
      // 头部之后依次是激活行号区、轨道位置区和五元组（行、词、千分进度、演唱中、抬升）。
      // 帧视图不交给 React，只有场景边界变化才会分配新的索引对象。
      for (let i = 0, p = header + 2 * rows.length; i < frame[1]!; i++, p += wordSize) {
        const listeners = mounted.get(frame[p]!);
        if (listeners)
          for (const paint of listeners)
            paint(frame[p + 1]!, frame[p + 2]!, !!frame[p + 3], frame[p + 4]!);
      }
    }
    if (reset || !engine) {
      for (const [id, listeners] of mounted) {
        const { line } = rows[id]!;
        if (!reset && (ms < line.startTime || before >= line.endTime)) continue;
        for (const paint of listeners) paintRow(id, paint);
      }
    }
    for (const [index, lane] of lanes) {
      // 零时长署名单独占轨时没有可插值的锚点，不能复用上一段同编号轨道的坐标。
      lane.move(ms, lane.anchors.length ? output?.[header + rows.length + index] : 0);
    }
    return scene;
  }

  return { layout, tick, connect, watchWords, registerLane };
}

const empty = new Float64Array();
export type LyricPlayback = ReturnType<typeof createLyricPlayback>;
