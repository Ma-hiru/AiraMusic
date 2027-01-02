//! 原生音频服务只处理音源、输出设备和实时采样。歌曲、播放队列及 API 均由控制端管理。
mod analyzer;
pub mod player;
pub mod server;
pub mod websocket;

pub use player::Player;
pub use server::{Server, ServerConfig};
