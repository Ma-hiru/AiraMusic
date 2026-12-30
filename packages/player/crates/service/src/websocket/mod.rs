//! 音频控制与可视化共用一条 /ws 路由。浏览器握手提供两个子协议，
//! `aira-player-v1` 和 `key.<宿主生成的密钥>`，密钥应使用 UUID 或无填充的 base64url。
//! 原生客户端也可使用 Authorization Bearer。连接角色通过查询参数 role 选择。
//!
//! - `/ws?role=controller` 供隐藏窗口独占。每次 load 分配新的 loadId，
//!   命令回执只表示 mpv 接受了操作，加载和播放结果由后续事件给出。
//! - `/ws?role=observer` 只读，可独立订阅频谱、波形或交错 PCM。
//!   只需二进制时把 state 和 events 同时设为 false，无须订阅播放控制窗口。
//! - 首包为 snapshot。change 按 revision 递增，先更新本地快照，再按数组顺序派发事件。
//!   reply 用 requestId 对应回调，不要用它过滤同 revision 的 change 事件。
//! - subscribe 替换当前连接的订阅，subscribed 返回生效配置和帧格式。
//!   二进制仅用于实时消费，慢连接允许丢帧。详见 [binary::BinaryFormat]。
//!
//! 在 service 目录执行 `cargo run --example export_types` 导出协议类型到 target/bindings。
pub mod binary;
mod connection;
mod handler;
mod protocol;

pub(crate) use handler::upgrade;
pub use protocol::*;
