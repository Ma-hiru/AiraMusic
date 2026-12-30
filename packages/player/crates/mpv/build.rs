use std::{env, path::PathBuf};

fn main() {
    println!("cargo::rerun-if-env-changed=MPV_LIBRARY_DIR");
    let (platform, library) = match env::var("CARGO_CFG_TARGET_OS").unwrap().as_str() {
        "macos" => ("darwin", "libmpv.dylib"),
        "linux" => ("linux", "libmpv.so"),
        "windows" => ("win32", "mpv.lib"),
        os => panic!("暂不支持在 {os} 上链接 libmpv"),
    };

    // prepare.ts 使用 Node 的平台、架构名。这里必须按 Cargo 的目标选择，
    // 交叉编译时不能拿运行 build.rs 的宿主机架构去找动态库。
    let directory = env::var_os("MPV_LIBRARY_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
                "aarch64" => "arm64",
                "x86_64" => "x64",
                arch => panic!("暂不支持为 {arch} 链接 libmpv"),
            };
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join(format!("../../.cache/mpv/install/{platform}-{arch}/lib"))
        });
    let file = directory.join(library);
    if !file.is_file() {
        panic!(
            "找不到 {}，请先运行 yarn workspace @mahiru/player build:mpv 或设置 MPV_LIBRARY_DIR",
            file.display()
        );
    }
    println!("cargo::rerun-if-changed={}", file.display());
    // 旧版安装产物同样叫 libmpv，只有链接时才会暴露缺失符号。对项目构建的库
    // 提前给出重编译提示，显式指定纯二进制目录时仍允许调用方自行提供兼容库。
    let header = directory.join("../include/mpv/client.h");
    if env::var_os("MPV_LIBRARY_DIR").is_none() || header.is_file() {
        println!("cargo::rerun-if-changed={}", header.display());
        if !std::fs::read_to_string(&header)
            .is_ok_and(|text| text.contains("mpv_aira_set_pcm_callback("))
        {
            panic!("当前 libmpv 缺少 PCM 扩展，请运行 yarn workspace @mahiru/player build:mpv");
        }
    }
    // rsmpv-sys 已经声明了 -lmpv。这里只补充搜索目录，避免依赖全局安装的 mpv。
    let directory = directory.canonicalize().unwrap();
    println!("cargo::rustc-link-search=native={}", directory.display());
    if platform == "linux" {
        // cargo run/test 不会自动把 target 目录外的库加入 LD_LIBRARY_PATH。
        println!("cargo::rustc-link-arg=-Wl,-rpath,{}", directory.display());
    }
}
