use super::{FLOW, Row, VERTICAL, VOCAL, unpack};
use wasm_bindgen::prelude::*;

/// 排版只依赖时序与声部。输出按原行号索引的二元组，保持文本、歌手链接和
/// React 的 key 全在 UI 侧。布局改变时只生成当前模式的方案，无需逐行跨边界。
#[wasm_bindgen(js_name = planLyricLayout)]
pub fn plan_lyric_layout(mode: u8, input: &[f64]) -> Vec<u32> {
    let rows = unpack(input);
    let mut plan = vec![0; rows.len() * 2];
    match mode {
        FLOW => flow(&rows, &mut plan),
        VERTICAL => columns(&rows, &mut plan),
        _ => ribbon(&rows, &mut plan),
    }
    plan
}

fn columns(rows: &[Row], plan: &mut [u32]) {
    // 同组最多四列。组内短应答不改变阅读中心，是否能放下由浏览器实测决定。
    let mut first = 0;
    for (i, row) in rows.iter().enumerate() {
        let head = rows[first];
        if i > 0
            && row.kind == VOCAL
            && head.kind == VOCAL
            && i - first < 4
            && (row.start < head.end
                || (row.start - head.start < 1550.0 && row.start - rows[i - 1].end < 600.0))
        {
            continue;
        }
        for pair in plan[first * 2..i * 2].as_chunks_mut::<2>().0 {
            pair.copy_from_slice(&[first as u32, (i - 1) as u32]);
        }
        first = i;
    }
    for pair in plan[first * 2..].as_chunks_mut::<2>().0 {
        pair.copy_from_slice(&[first as u32, (rows.len() - 1) as u32]);
    }
}

fn flow(rows: &[Row], plan: &mut [u32]) {
    // 有显式声部时服从原始标记。未标记的并唱按左侧可用时间分配，分组期间不换边。
    let mut group = Vec::new();
    let mut end = f64::NEG_INFINITY;
    let assign = |group: &[usize], plan: &mut [u32]| {
        if group.iter().any(|&id| rows[id].voice != 0) {
            return;
        }
        let mut left = f64::NEG_INFINITY;
        for &id in group {
            if rows[id].start < left {
                plan[id * 2] = 1;
            } else {
                left = rows[id].end;
            }
        }
    };
    for (i, row) in rows.iter().enumerate() {
        plan[2 * i] = u32::from(row.voice != 0);
        if row.kind != VOCAL {
            continue;
        }
        if row.start >= end {
            assign(&group, plan);
            group.clear();
        }
        group.push(i);
        end = end.max(row.end);
    }
    assign(&group, plan);
}

fn ribbon(rows: &[Row], plan: &mut [u32]) {
    let mut group: Vec<usize> = Vec::new();
    let mut end = f64::NEG_INFINITY;
    let mut passage = 0;
    let mut count = 0;
    let mut ends = Vec::<f64>::new();
    let mut assign = |group: &[usize], plan: &mut [u32]| {
        if group.is_empty() {
            return;
        }
        let mut voices = 0u8;
        ends.clear();
        // 先取整段最大重叠数，再给有标记的应答保留独立位置。
        // 同轨数相邻段共用第一行标识，换句时无需重新挂载整条轨道。
        for &id in group {
            let row = rows[id];
            voices |= 1 << row.voice;
            if let Some(free) = ends.iter_mut().find(|v| **v <= row.start) {
                *free = row.end;
            } else {
                ends.push(row.end);
            }
        }
        let width = ends.len().max(voices.count_ones().min(2) as usize);
        if count != width {
            count = width;
            passage = group[0] as u32;
        }
        let primary = voices.trailing_zeros() as u8;
        ends.resize(count, f64::NEG_INFINITY);
        ends.fill(f64::NEG_INFINITY);
        for &id in group {
            let row = rows[id];
            let preferred = if row.voice == primary {
                0
            } else if row.voice == 1 {
                1
            } else {
                count - 1
            };
            let slot = if ends[preferred] <= row.start {
                preferred
            } else {
                ends.iter().position(|&v| v <= row.start).unwrap_or(0)
            };
            ends[slot] = row.end;
            plan[id * 2] = passage;
            plan[id * 2 + 1] = slot as u32;
        }
    };
    for (i, row) in rows.iter().enumerate() {
        if row.kind != VOCAL {
            continue;
        }
        let reply = group.last().is_some_and(|&id| {
            let prev = rows[id];
            prev.voice != row.voice
                && row.start - end < 1100.0
                && prev.end - prev.start <= 2500.0
                && row.end - row.start <= 2500.0
        });
        if row.start >= end && !reply {
            assign(&group, plan);
            group.clear();
        }
        group.push(i);
        end = end.max(row.end);
    }
    assign(&group, plan);
    // 署名和间奏预占下段主轨，末尾没有下段时沿用上一段，均不增加声部数。
    for (i, row) in rows.iter().enumerate().rev() {
        if row.kind == VOCAL {
            passage = plan[i * 2];
        } else {
            plan[i * 2] = passage;
        }
    }
}
