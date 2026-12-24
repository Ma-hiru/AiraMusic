use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize, TS)]
pub struct Album {
    pub id: i64,
    pub name: String,
    pub pic_url: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize, TS)]
pub struct Artist {
    pub id: i64,
    pub name: String,
    pub alias_name: String,
    pub translate_name: String,
    pub avatar_url: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize, TS)]
pub struct Track {
    pub id: i64,
    pub title: String,
    pub duration_ms: u32,
    pub translate_title: String,
    pub alias_title: String,
    pub album: Album,
    pub artists: Vec<Artist>,
}
