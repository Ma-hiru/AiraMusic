fn main() {
    // mpv crate 的链接参数只作用于它自己的测试和示例。发布包把 libmpv.so.2
    // 放在 player 旁边，让动态加载器相对于可执行文件查找，不依赖启动时的工作目录。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo::rustc-link-arg=-Wl,-rpath,$ORIGIN");
    }
}
