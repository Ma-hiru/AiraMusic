//! 队列和最近播放记录负责业务状态。服务决定何时解析音源、执行播放或上报。
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OriginKind {
    Playlist,
    Album,
    Fm,
    Intelligence,
    #[default]
    Other,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackOrigin {
    pub kind: OriginKind,
    pub source_id: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackSummary {
    pub name: String,
    pub artists: Vec<String>,
    pub album: String,
    pub duration_ms: u64,
    pub cover_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub track_id: u64,
    #[serde(default)]
    pub origin: TrackOrigin,
    pub summary: Option<TrackSummary>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RepeatMode {
    #[default]
    Off,
    One,
    All,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InsertPosition {
    Next,
    End,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Queue {
    entries: Vec<QueueItem>,
    /// 播放顺序引用歌曲 ID。修改规范序和随机顺序时，当前曲目的身份仍然稳定。
    order: Vec<u64>,
    current: Option<u64>,
    repeat: RepeatMode,
    shuffle: bool,
    mark_id: String,
    version: u64,
}

impl Default for Queue {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            order: Vec::new(),
            current: None,
            repeat: RepeatMode::Off,
            shuffle: false,
            mark_id: new_mark(),
            version: 0,
        }
    }
}

impl Queue {
    pub fn version(&self) -> u64 {
        self.version
    }

    pub fn mark_id(&self) -> &str {
        &self.mark_id
    }

    pub fn entries(&self) -> &[QueueItem] {
        &self.entries
    }
    pub fn order(&self) -> &[u64] {
        &self.order
    }
    pub fn current_id(&self) -> Option<u64> {
        self.current
    }
    pub fn repeat(&self) -> RepeatMode {
        self.repeat
    }
    pub fn shuffle(&self) -> bool {
        self.shuffle
    }

    pub fn position(&self) -> Option<usize> {
        self.current
            .and_then(|id| self.order.iter().position(|&entry| entry == id))
    }

    pub fn entry(&self, id: u64) -> Option<&QueueItem> {
        self.entries.iter().find(|entry| entry.track_id == id)
    }

    pub fn same(&self, entries: &[QueueItem]) -> bool {
        self.entries.len() == entries.len()
            && self
                .entries
                .iter()
                .zip(entries)
                .all(|(a, b)| a.track_id == b.track_id && a.origin == b.origin)
    }

    pub fn select(&mut self, id: Option<u64>) -> bool {
        if id.is_some_and(|id| self.entry(id).is_none()) {
            return false;
        }
        self.current = id;
        true
    }

    pub fn replace(&mut self, entries: Vec<QueueItem>, current: Option<u64>, mark: Option<String>) {
        let mut seen = HashSet::new();
        self.entries = entries
            .into_iter()
            .filter(|entry| seen.insert(entry.track_id))
            .collect();
        self.current = current.filter(|&id| self.entry(id).is_some());
        self.mark_id = mark.unwrap_or_else(new_mark);
        self.rebuild_order();
    }

    pub fn set_repeat(&mut self, repeat: RepeatMode) {
        self.repeat = repeat;
    }

    pub fn set_shuffle(&mut self, shuffle: bool) {
        if self.shuffle != shuffle {
            self.shuffle = shuffle;
            self.rebuild_order();
        }
    }

    pub fn clear(&mut self) {
        self.replace(Vec::new(), None, None);
    }

    pub fn add(&mut self, entry: QueueItem, position: InsertPosition) {
        let id = entry.track_id;
        if self.current == Some(id) && position == InsertPosition::Next {
            return;
        }
        self.entries.retain(|entry| entry.track_id != id);
        self.order.retain(|&entry| entry != id);
        self.entries.push(entry);
        match position {
            InsertPosition::End => self.order.push(id),
            InsertPosition::Next => {
                let index = self.position().map_or(0, |index| index + 1);
                self.order.insert(index, id);
            }
        }
        self.changed();
    }

    pub fn add_list(&mut self, mut entries: Vec<QueueItem>) {
        if entries.is_empty() {
            return;
        }
        // 逐首加到末尾会把同 ID 移到最后一次出现的位置。批量插入保持这一顺序。
        let mut incoming = HashSet::new();
        entries.reverse();
        entries.retain(|entry| incoming.insert(entry.track_id));
        entries.reverse();
        self.entries
            .retain(|entry| !incoming.contains(&entry.track_id));
        self.order.retain(|id| !incoming.contains(id));
        self.order
            .extend(entries.iter().map(|entry| entry.track_id));
        self.entries.extend(entries);
        self.changed();
    }

    pub fn remove(&mut self, id: u64) -> bool {
        let Some(index) = self.order.iter().position(|&item| item == id) else {
            return false;
        };
        self.order.remove(index);
        self.entries.retain(|entry| entry.track_id != id);
        if self.current == Some(id) {
            self.current = self
                .order
                .get(index.min(self.order.len().saturating_sub(1)))
                .copied();
        }
        self.changed();
        true
    }

    /// 按当前播放序遍历。网络解析由调用方完成，列表循环时最多尝试每首歌一次。
    pub fn candidates(&self, previous: bool, natural_end: bool) -> Vec<u64> {
        if natural_end && self.repeat == RepeatMode::One {
            return self.current.into_iter().collect();
        }
        let len = self.order.len() as isize;
        if len == 0 {
            return Vec::new();
        }
        let start = self.position().map_or(-1, |index| index as isize);
        let direction = if previous { -1 } else { 1 };
        (1..=len)
            .map(|step| start + step * direction)
            .take_while(|&index| self.repeat == RepeatMode::All || (0..len).contains(&index))
            .map(|index| {
                let index = if previous && start == -1 {
                    index + 1
                } else {
                    index
                };
                self.order[index.rem_euclid(len) as usize]
            })
            .collect()
    }

    /// 读取磁盘版本后校验引用。旧数据缺失播放序时，按规范序补齐。
    pub fn repair(&mut self) {
        let mut ids = HashSet::new();
        self.entries.retain(|item| ids.insert(item.track_id));
        let mut seen = HashSet::new();
        self.order.retain(|id| ids.contains(id) && seen.insert(*id));
        self.order.extend(
            self.entries
                .iter()
                .map(|entry| entry.track_id)
                .filter(|id| !seen.contains(id)),
        );
        self.current = self.current.filter(|id| ids.contains(id));
    }

    fn rebuild_order(&mut self) {
        self.order = self.entries.iter().map(|entry| entry.track_id).collect();
        if self.shuffle {
            let rest = if let Some(index) = self.position() {
                self.order.swap(0, index);
                &mut self.order[1..]
            } else {
                &mut self.order[..]
            };
            rest.shuffle(&mut rand::rng());
        }
        self.version += 1;
    }

    fn changed(&mut self) {
        self.version += 1;
        self.mark_id = new_mark();
    }
}

fn new_mark() -> String {
    format!("{:016x}", rand::random::<u64>())
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub track: QueueItem,
    pub played_ms: u64,
    pub played_at_ms: u64,
}

#[derive(Clone, Default, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct History {
    pub list: Vec<HistoryItem>,
}

impl History {
    pub fn record(&mut self, item: HistoryItem) -> bool {
        // 原播放器按整秒判断，只有超过五秒才记一条最近播放。
        if item.played_ms / 1000 <= 5 {
            return false;
        }
        self.remove(item.track.track_id);
        self.list.insert(0, item);
        true
    }

    pub fn remove(&mut self, track_id: u64) {
        self.list.retain(|item| item.track.track_id != track_id);
    }

    pub fn clear(&mut self) {
        self.list.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn items(ids: &[u64]) -> Vec<QueueItem> {
        ids.iter()
            .map(|&id| QueueItem {
                track_id: id,
                origin: Default::default(),
                summary: None,
            })
            .collect()
    }

    #[test]
    fn shuffle_preserves_current_and_inserts_next_without_reshuffling() {
        let mut queue = Queue::default();
        queue.replace(items(&[1, 2, 3, 4]), Some(2), None);
        queue.set_shuffle(true);
        assert_eq!(queue.order()[0], 2);
        let rest = queue.order()[1..].to_vec();
        queue.add(items(&[5]).remove(0), InsertPosition::Next);
        assert_eq!(queue.order(), &[&[2, 5], rest.as_slice()].concat());
        queue.remove(2);
        assert_eq!(queue.current_id(), Some(5));
        queue.set_shuffle(false);
        assert_eq!(queue.order(), &[1, 3, 4, 5]);
    }

    #[test]
    fn repeats_only_on_natural_end_and_bounds_wrap() {
        let mut queue = Queue::default();
        queue.replace(items(&[1, 2, 3]), Some(2), None);
        queue.set_repeat(RepeatMode::One);
        assert_eq!(queue.candidates(false, true), [2]);
        assert_eq!(queue.candidates(false, false), [3]);
        queue.set_repeat(RepeatMode::All);
        assert_eq!(queue.candidates(false, true), [3, 1, 2]);
        queue.select(None);
        assert_eq!(queue.candidates(true, false), [3, 2, 1]);
    }

    #[test]
    fn batch_reorders_existing_items_and_keeps_the_current_song() {
        let mut queue = Queue::default();
        queue.replace(items(&[1, 2, 3]), Some(2), None);
        queue.add_list(items(&[2, 4, 2]));
        assert_eq!(queue.order(), &[1, 3, 4, 2]);
        assert_eq!(queue.position(), Some(3));
    }

    #[test]
    fn history_uses_actual_listening_time_and_moves_a_replay_to_the_front() {
        let mut history = History::default();
        let mut item = HistoryItem {
            track: items(&[1]).remove(0),
            played_ms: 5999,
            played_at_ms: 1,
        };
        assert!(!history.record(item.clone()));
        item.played_ms = 6000;
        assert!(history.record(item.clone()));
        item.played_at_ms = 2;
        assert!(history.record(item.clone()));
        assert_eq!(history.list, [item]);
    }
}
