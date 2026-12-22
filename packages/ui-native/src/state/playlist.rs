use crate::model::{player::Queue, track::Track};
use gpui::Global;
#[derive(Default)]
pub(super) struct PlaylistState {
    pub revision: String,
    playable: Vec<bool>,
    liked: Vec<bool>,
    pub tracks: Vec<Track>,
    pub position: Option<usize>,
    index: Vec<String>,
}
impl Global for PlaylistState {}
impl PlaylistState {
    pub fn replace(&mut self, queue: Queue) {
        self.revision = queue.revision;
        self.playable.clear();
        self.liked.clear();
        self.tracks = queue.tracks;
        // 搜索索引只在队列成员/顺序改变时重建。进度、红心和切歌不会重扫歌单。
        self.index = self
            .tracks
            .iter()
            .map(|t| {
                let mut fields = vec![&t.title, &t.alias_title, &t.translate_title, &t.album.name];
                for artist in &t.artists {
                    fields.extend([&artist.name, &artist.alias_name, &artist.translate_name]);
                }
                fields
                    .into_iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>()
                    .join(" ")
                    .to_lowercase()
            })
            .collect();
        self.set_position(queue.position);
    }
    pub fn apply_availability(&mut self, revision: String, playable: Vec<bool>, liked: Vec<bool>) {
        // 空闲计算可能晚于下一次换列表完成；即使长度相同也不能套用旧顺序的权限。
        if self.revision == revision
            && playable.len() == self.tracks.len()
            && liked.len() == self.tracks.len()
        {
            self.liked = liked;
            self.playable = playable;
        }
    }
    pub fn liked(&self, index: usize) -> Option<bool> {
        self.liked.get(index).copied()
    }
    pub fn playable(&self, index: usize) -> Option<bool> {
        self.playable.get(index).copied()
    }
    pub fn set_position(&mut self, position: i32) {
        self.position = usize::try_from(position)
            .ok()
            .filter(|&i| i < self.tracks.len());
    }
    pub fn search(&self, query: &str) -> Vec<usize> {
        let query = query.to_lowercase();
        let words: Vec<_> = query.split_whitespace().collect();
        self.index
            .iter()
            .enumerate()
            .filter_map(|(i, s)| words.iter().all(|w| s.contains(w)).then_some(i))
            .collect()
    }
}

#[test]
fn search_in_play_order() {
    let mut q = PlaylistState::default();
    let tracks = (1..=3)
        .map(|id| Track {
            id,
            duration_ms: 120000,
            title: format!("Sea {id}"),
            alias_title: "海".into(),
            translate_title: String::new(),
            album: crate::model::track::Album {
                id,
                name: "早晨".into(),
                pic_url: String::new(),
            },
            artists: vec![crate::model::track::Artist {
                id,
                name: "Rain".into(),
                alias_name: "雨".into(),
                translate_name: String::new(),
                avatar_url: String::new(),
            }],
        })
        .collect();
    q.replace(Queue {
        tracks,
        position: 1,
        revision: "v1".into(),
    });
    assert_eq!(q.search("早晨 雨 sEA 2"), [1]);
    assert_eq!(q.search("  "), [0, 1, 2]);
    q.apply_availability("old".into(), vec![true; 3], vec![false; 3]);
    q.apply_availability("v1".into(), vec![false; 2], vec![false; 2]);
    q.apply_availability("v1".into(), vec![true; 3], vec![false; 2]);
    assert_eq!(q.liked(0), None);
    assert_eq!(q.playable(0), None);
    q.apply_availability(
        "v1".into(),
        vec![true, false, true],
        vec![false, true, false],
    );
    assert_eq!(q.liked(q.search("雨 2")[0]), Some(true));
    assert_eq!(q.playable(q.search("雨 2")[0]), Some(false));
    assert_eq!(q.playable(2), Some(true));
    q.set_position(-1);
    assert_eq!(q.position, None);
    assert_eq!(q.search("海 rain"), [0, 1, 2]);
    assert!(q.search("不存在").is_empty());
    q.replace(Queue {
        tracks: q.tracks.clone(),
        position: 0,
        revision: "v2".into(),
    });
    assert_eq!(q.liked(1), None);
    assert_eq!(q.playable(1), None);
}
