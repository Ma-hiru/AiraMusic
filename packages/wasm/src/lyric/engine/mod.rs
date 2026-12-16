mod layout;
mod ribbon;

use js_sys::Float64Array;
use ribbon::Ribbon;
use wasm_bindgen::prelude::*;

const FLOW: u8 = 0;
const VERTICAL: u8 = 2;
const VOCAL: u8 = 0;
const CREDIT: u8 = 1;
const WAIT: u8 = 2;
const HEADER: usize = 8;
const WORD_SIZE: usize = 5;

#[derive(Clone, Copy)]
struct Row {
    start: f64,
    end: f64,
    kind: u8,
    voice: u8,
}

fn unpack(input: &[f64]) -> Vec<Row> {
    input
        .as_chunks::<4>()
        .0
        .iter()
        .map(|row| Row {
            start: row[0],
            end: row[1],
            kind: row[2] as u8,
            voice: (row[3] as u8).min(2),
        })
        .collect()
}

struct Interval {
    start: f64,
    end: f64,
    row: usize,
    word: usize,
}

struct Cursor {
    sorted: Vec<Interval>,
    latest_end: Vec<f64>,
    active: Vec<usize>,
    next: usize,
}

impl Cursor {
    fn new(mut intervals: Vec<Interval>) -> Self {
        intervals.sort_by(|a, b| a.start.total_cmp(&b.start));
        let mut end = f64::NEG_INFINITY;
        let latest_end = intervals
            .iter()
            .map(|item| {
                end = end.max(item.end);
                end
            })
            .collect();
        Self {
            sorted: intervals,
            latest_end,
            active: Vec::new(),
            next: 0,
        }
    }

    /// 跳转只找覆盖目标时刻的区间。前缀最大结束时间能保留跨过多个短句的长和声，
    /// 又不必为每一个边界保存一份声部快照。跳过的词由 UI 一次性校正已挂载部分。
    fn seek(&mut self, time: f64) {
        self.next = self.sorted.partition_point(|i| i.start <= time);
        let first = self.latest_end[..self.next].partition_point(|&end| end <= time);
        self.active.clear();
        self.active
            .extend((first..self.next).filter(|&i| self.sorted[i].end > time));
    }

    /// 先收集本帧开始的区间再结算结束。即便一个极短的词在两帧之间唱完，
    /// 也会收到一次 100% 的终态。同一时刻开始的行保留源顺序。
    fn enter(&mut self, time: f64) {
        while self.next < self.sorted.len() && self.sorted[self.next].start <= time {
            self.active.push(self.next);
            self.next += 1;
        }
    }

    fn current_row(&self) -> f64 {
        if self.next == 0 {
            -1.0
        } else {
            self.sorted[self.next - 1].row as f64
        }
    }
}

#[wasm_bindgen]
pub struct LyricEngine {
    flow: bool,
    count: usize,
    rows: Cursor,
    words: Cursor,
    endings: Vec<(f64, usize)>,
    ended: usize,
    credits: Vec<(f64, f64, usize)>,
    waits: Vec<(f64, f64, usize)>,
    lanes: Vec<Ribbon>,
    output: Box<[f64]>,
}

fn covering(intervals: &[(f64, f64, usize)], time: f64) -> f64 {
    let i = intervals.partition_point(|entry| entry.0 <= time);
    if i > 0 && intervals[i - 1].1 > time {
        intervals[i - 1].2 as f64
    } else {
        -1.0
    }
}

#[wasm_bindgen]
impl LyricEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(mode: u8, lines: &[f64], tokens: &[f64]) -> Self {
        let flow = mode == FLOW;
        let source = unpack(lines);
        let count = source.len();
        let mut intervals = Vec::with_capacity(count);
        let mut endings = Vec::with_capacity(count);
        let mut credits = Vec::new();
        let mut waits = Vec::new();
        for (row, line) in source.into_iter().enumerate() {
            if flow && line.kind != VOCAL {
                // 接唱沿用旧时间轴中包含结束毫秒的署名和间奏。横卷、竖读的
                // 署名与间奏本身已经是左闭右开的独立行，直接参加下方的行游标。
                let span = (line.start, line.end + 1.0, row);
                if line.kind == CREDIT {
                    credits.push(span);
                }
                if line.kind == WAIT {
                    waits.push(span);
                }
                continue;
            }
            if line.end > line.start || flow {
                intervals.push(Interval {
                    start: line.start,
                    end: line.end,
                    row,
                    word: 0,
                });
                endings.push((line.end, row));
            }
        }
        endings.sort_by(|a, b| a.0.total_cmp(&b.0));
        let words = tokens
            .as_chunks::<4>()
            .0
            .iter()
            .map(|w| Interval {
                start: w[0],
                end: w[1],
                row: w[2] as usize,
                word: w[3] as usize,
            })
            .collect::<Vec<_>>();
        // 固定分区避免热路径分配、生成 JS 对象或逐词调用 WASM。
        // 头部八项，随后依次为最多 count 个激活行号、count 个轨道位置、逐词增量。
        let output = vec![0.0; HEADER + 2 * count + words.len() * WORD_SIZE].into_boxed_slice();
        Self {
            flow,
            count,
            rows: Cursor::new(intervals),
            words: Cursor::new(words),
            endings,
            ended: 0,
            credits,
            waits,
            lanes: Vec::new(),
            output,
        }
    }

    /// 视图仅在引擎存活且线性内存未增长时有效。output 自身不再变长，
    /// JS 在 memory.grow 后重取视图，卸载时先放弃引用再 free。
    pub fn frame(&self) -> Float64Array {
        unsafe { Float64Array::view(&self.output) }
    }

    #[wasm_bindgen(js_name = setGeometry)]
    pub fn set_geometry(&mut self, lane: usize, anchors: &[f64]) {
        if lane >= self.count {
            return;
        }
        if self.lanes.len() <= lane {
            self.lanes.resize_with(lane + 1, Ribbon::default);
        }
        self.lanes[lane].update(anchors);
        while self.lanes.last().is_some_and(Ribbon::is_empty) {
            self.lanes.pop();
        }
    }

    /// 每个音频帧只进入一次。返回值只表示场景边界变化；词色和轨道位移始终走共享缓冲。
    pub fn tick(&mut self, time: f64, reset: bool) -> bool {
        let before = (self.rows.next, self.ended);
        if reset {
            self.rows.seek(time);
            self.ended = self.endings.partition_point(|entry| entry.0 <= time);
            self.words.seek(time);
        } else {
            self.rows.enter(time);
            while self.ended < self.endings.len() && self.endings[self.ended].0 <= time {
                self.ended += 1;
            }
        }
        let mut changed = reset || before != (self.rows.next, self.ended);
        let out = &mut self.output;
        if self.flow {
            let credit = covering(&self.credits, time);
            let wait = covering(&self.waits, time);
            changed |= credit != out[6] || wait != out[7];
            out[6] = credit;
            out[7] = wait;
        }
        if changed {
            let rows = &mut self.rows;
            rows.active.retain(|&i| rows.sorted[i].end > time);
            out[0] = rows.active.len() as f64;
            out[2] = rows.current_row();
            out[3] = rows.sorted.get(rows.next).map_or(-1.0, |v| v.row as f64);
            out[4] = if self.ended > 0 {
                self.endings[self.ended - 1].1 as f64
            } else {
                -1.0
            };
            out[5] = if self.ended > 1 {
                self.endings[self.ended - 2].1 as f64
            } else {
                -1.0
            };
            for (dst, &i) in out[HEADER..].iter_mut().zip(&rows.active) {
                *dst = rows.sorted[i].row as f64;
            }
        }
        for (lane, ribbon) in self.lanes.iter_mut().enumerate() {
            out[HEADER + self.count + lane] = ribbon.position(time, reset);
        }

        let words = &mut self.words;
        let mut dirty = 0;
        if !reset {
            words.enter(time);
            let offset = HEADER + 2 * self.count;
            words.active.retain(|&i| {
                let word = &words.sorted[i];
                let singing = time < word.end;
                let duration = word.end - word.start;
                let fraction = if singing {
                    (time - word.start) / duration
                } else {
                    1.0
                };
                let rise = if self.flow && singing && duration >= 800.0 {
                    (std::f64::consts::PI * fraction).sin() * -0.045
                } else {
                    0.0
                };
                let begin = offset + dirty * WORD_SIZE;
                out[begin..begin + WORD_SIZE].copy_from_slice(&[
                    word.row as f64,
                    word.word as f64,
                    (fraction * 1000.0).round(),
                    f64::from(singing),
                    rise,
                ]);
                dirty += 1;
                singing
            });
        }
        out[1] = dirty as f64;
        changed
    }
}
