//! cargo run --example export_types -- [输出目录]
//! 默认只写 target，方便 CI 和下层应用选择何时生成、何处引用。
use service::websocket::{ClientRole, Message, Request, binary::BinaryFrame};
use std::path::PathBuf;
use ts_rs::{Config, TS};

fn main() -> anyhow::Result<()> {
    let output = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/bindings"));
    let config = Config::new().with_large_int("number").with_out_dir(&output);
    Request::export_all(&config)?;
    Message::export_all(&config)?;
    ClientRole::export_all(&config)?;
    BinaryFrame::export_all(&config)?;
    println!("{}", output.display());
    Ok(())
}
