# <img src="packages/app/assets/logo.svg" width="28" alt="AiraMusic Logo" /> AiraMusic

[下载](https://github.com/Ma-hiru/AiraMusic/releases) · [功能概览](#功能概览) · [Aira Spotlight](#aira-spotlight) · [界面预览](#界面预览) · [架构设计](#架构设计) · [本地开发](#本地开发)

AiraMusic 是一款第三方网易云音乐桌面客户端。评论、图片、歌单、专辑和设置都可以在独立窗口中打开。
支持封面动态取色、逐字歌词(多行歌词、多歌词源)、音乐频谱、桌面歌词和托盘控制、Spotlight，也提供音乐 Agent
和外部 MCP 接入。

> [!IMPORTANT]
> AiraMusic 不提供任何音乐下载功能，也不存在任何 “解锁” 行为，同时会加密中间缓存。推荐开通网易云黑胶会员使用。

<p align="center"><img src="docs/images/all_windows.png" alt="AiraMusic 多窗口" width="1600" /></p>

<p align="center"><img src="docs/images/home.png" alt="AiraMusic 主页" width="800" /></p>

<p align="center"><img src="docs/images/player.png" alt="AiraMusic 播放页" width="800" /></p>

<p align="center"><img src="docs/images/player2.png" alt="AiraMusic 播放页 2" width="800" /></p>

<p align="center"><img src="docs/images/artist.png" alt="AiraMusic 歌手" width="800" /></p>

<p align="center"><img src="docs/images/spotlight.png" alt="AiraMusic 播放页 3" width="800" /></p>

<p align="center"><img src="docs/images/notify.png" alt="AiraMusic 迷你播放器" width="500" /></p>

<p align="center"><img src="docs/images/mini.png" alt="AiraMusic 迷你播放器" width="372" /></p>

> [!IMPORTANT]
> 音乐 Agent 需要用户自行配置模型服务；本地 Ollama 的 API Key 可留空。AiraMusic 不附带模型额度。

## 功能概览

- **听歌与发现**　从首页推荐、私人 FM（漫游）或心动模式发现新歌，也可以搜索歌曲、歌手、专辑和歌单，在听歌足迹里找回听过的歌，查看统计。
- **独立多窗口**　边听歌边看评论、翻专辑封面或整理播放列表。开启「设置 → 偏好 →
  默认使用展示窗」后，歌单、歌手和专辑详情也会在独立窗口打开。
- **播放页与歌词**　播放页跟随封面变换主题色，搭配流体背景和实时音乐频谱。歌词支持逐字高亮、对唱和注音，也可以单独放在桌面上。
- **桌面控制**　用迷你播放器或托盘菜单切歌。macOS 支持灵动岛歌词和 Dock 右键菜单，Windows 支持任务栏封面缩略图。
- **[Aira Spotlight](#aira-spotlight)**　不用切回主窗口，按全局快捷键就能搜索当前播放列表、安排下一首或展开歌词。
- **切歌通知**　通知可以拖到喜欢的位置，鼠标悬停时可查看进度、切歌或点喜欢，点击展开按钮还能看到最近播放的歌曲和下一首。
- **操作提示**　调节音量、标记喜欢或切换播放模式时，屏幕顶部会短暂显示操作结果。
- **音乐 Agent**　接入 OpenAI 兼容服务或本地 Ollama 后，可以直接问「这首歌收录在哪张专辑？」或让它「找几首风格相似的歌加入播放列表」。
- **外部 MCP 接入**　在设置中选择允许本机其他 MCP 客户端使用的功能，例如查询正在播放的歌曲、搜索音乐或控制播放。

### Aira Spotlight

在任意应用中按 **Ctrl + Shift + J**，输入歌名、歌手或专辑名，就能在当前播放列表里找歌。
也可以点击迷你播放器或 macOS 灵动岛上的播放列表按钮打开 Spotlight。

| 按键          | 操作       |
|---------------|------------|
| ↑ / ↓         | 选择歌曲   |
| Enter         | 立即播放   |
| Shift + Enter | 设为下一首 |
| Esc           | 关闭窗口   |

在「设置 → 快捷键」中可以修改全局快捷键。Spotlight 和切歌通知默认开启，可在「设置 → 偏好」中分别关闭。

## 界面预览

### 主界面

| 推荐首页                                    | 播放列表                                     |
|---------------------------------------------|----------------------------------------------|
| ![AiraMusic 推荐首页](docs/images/home.png) | ![AiraMusic 播放列表](docs/images/list2.png) |

| 我喜欢的音乐                                     | 历史记录                                       |
|--------------------------------------------------|------------------------------------------------|
| ![AiraMusic 我喜欢的音乐](docs/images/liked.png) | ![AiraMusic 历史记录](docs/images/history.png) |

### 播放页

| 播放页 · 逐字歌词                             | 播放页 · 多行&对唱                             |
|-----------------------------------------------|------------------------------------------------|
| ![AiraMusic 播放页 1](docs/images/player.png) | ![AiraMusic 播放页 2](docs/images/player2.png) |

| 播放页 · 注音                                  | 播放列表抽屉                                |
|------------------------------------------------|---------------------------------------------|
| ![AiraMusic 播放页 3](docs/images/player3.png) | ![AiraMusic 播放列表](docs/images/list.png) |

### 歌单

| 歌单详情 · 歌曲                             | 歌单详情 · 相似歌单                              |
|---------------------------------------------|--------------------------------------------------|
| ![AiraMusic 歌单](docs/images/playlist.png) | ![AiraMusic 相似歌单](docs/images/playlist2.png) |

| 歌单简介弹层                                     | 多窗口：歌单 / 播放列表 / 评论                     |
|--------------------------------------------------|----------------------------------------------------|
| ![AiraMusic 歌单简介](docs/images/playlist3.png) | ![AiraMusic 歌单多窗口](docs/images/playlist4.png) |

### 专辑

| 专辑详情 · 歌曲                          | 专辑详情 · 其他专辑                           |
|------------------------------------------|-----------------------------------------------|
| ![AiraMusic 专辑](docs/images/album.png) | ![AiraMusic 其他专辑](docs/images/album2.png) |

### 歌手

| 歌手 · 热门歌曲                           | 歌手 · 专辑                                    |
|-------------------------------------------|------------------------------------------------|
| ![AiraMusic 歌手](docs/images/artist.png) | ![AiraMusic 歌手专辑](docs/images/artist2.png) |

| 歌手 · 介绍                                    | 歌手 · 相似歌手                                |
|------------------------------------------------|------------------------------------------------|
| ![AiraMusic 歌手介绍](docs/images/artist3.png) | ![AiraMusic 相似歌手](docs/images/artist4.png) |

### 辅助窗口

| 迷你播放器                                                                    | 托盘菜单&胶囊歌词(mac)                                                    |
|-------------------------------------------------------------------------------|---------------------------------------------------------------------------|
| <img src="docs/images/spotlight.png" width="372" alt="AiraMusic Spotlight" /> | <img src="docs/images/notify.png" width="188" alt="AiraMusic 切歌通知" /> |
| <img src="docs/images/mini.png" width="372" alt="AiraMusic 迷你播放器" />     | <img src="docs/images/tray.png" width="188" alt="AiraMusic 托盘菜单" />   |

### 收藏

| 喜欢的音乐 · 按歌手筛选                         | 收藏 · 歌单                                 | 收藏 · 专辑                                  |
|-------------------------------------------------|---------------------------------------------|----------------------------------------------|
| ![AiraMusic 按歌手筛选](docs/images/liked1.png) | ![AiraMusic 收藏歌单](docs/images/star.png) | ![AiraMusic 收藏专辑](docs/images/star2.png) |

### 搜索

| 实时热搜                                      | 搜索结果 · 单曲                                | 搜索结果 · 专辑                                |
|-----------------------------------------------|------------------------------------------------|------------------------------------------------|
| ![AiraMusic 实时热搜](docs/images/search.png) | ![AiraMusic 搜索单曲](docs/images/search2.png) | ![AiraMusic 搜索专辑](docs/images/search3.png) |

### 设置

| 设置 · 音质与输出设备                       | 设置 · 缓存                                      |
|---------------------------------------------|--------------------------------------------------|
| ![AiraMusic 设置](docs/images/settings.png) | ![AiraMusic 缓存设置](docs/images/settings2.png) |

| Agent 工作区                              | 设置 · 外部 MCP 接入                             |
|-------------------------------------------|--------------------------------------------------|
| ![AiraMusic Agent](docs/images/agent.png) | ![AiraMusic MCP 设置](docs/images/settings3.png) |

## 下载与平台

前往 [Releases](https://github.com/Ma-hiru/AiraMusic/releases) 获取。安装包类型和可用平台以 Releases
页面实际提供的文件为准。

| 平台                | 当前范围       | 打包目标                   |
|---------------------|----------------|----------------------------|
| Windows x64 / arm64 | 已配置发布构建 | NSIS、MSI                  |
| Linux x64 / arm64   | 已配置发布构建 | AppImage、deb、rpm、tar.gz |
| macOS x64 / arm64   | 已配置发布构建 | DMG、ZIP                   |

## 架构设计

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/Ma-hiru/AiraMusic)

| 子包                            | 主要用途                                                                  |
|---------------------------------|---------------------------------------------------------------------------|
| [ui](packages/ui)               | TS: 用 React 构建的主界面、播放页、迷你播放器、桌面歌词等窗口的界面与交互 |
| [ui-native](packages/ui-native) | Rust: 用 GPUI 绘制 Spotlight、切歌通知和屏幕顶部的操作提示                |
| [app](packages/app)             | TS: Electron 主进程，管理窗口、托盘、全局快捷键和后台服务                 |
| [native](packages/native)       | Rust: macOS 灵动岛、Windows 任务栏封面缩略图等系统功能                    |
| [agent](packages/agent)         | Rust: 连接模型服务，处理音乐助手的对话和工具调用                          |
| [store](packages/store)         | Go: 本地缓存服务，管理封面等资源的缓存与读取                              |
| [wasm](packages/wasm)           | Rust: 歌词解析、封面取色、频谱计算和流体背景渲染                          |
| [ipc](packages/ipc)             | TS: 定义 Electron 主进程与各窗口之间的消息和接口                          |
| [log](packages/log)             | TS: 主进程和各窗口共用的日志工具                                          |

## 本地开发

### 环境要求

- Node.js `^22.18.0 || ^24.11.0 || >=26.0.0`；CI 使用 Node.js 24
- Corepack 与 Yarn `4.18.1`，版本由根目录 `packageManager` 固定
- Rust stable，包含 `wasm32-unknown-unknown` target、`rustfmt` 和 `clippy`
- `wasm-pack` `0.15.0`
- Go `1.27.3`，版本以 `packages/store/go.mod` 为准

原生窗口使用 GPUI 0.3，构建前请准备对应平台的工具链。

- macOS（Apple Silicon 和 Intel）需要完整 Xcode，确保 `xcrun -sdk macosx metal --version` 能运行。若
  Xcode 缺少 Metal 工具链，可执行 `xcodebuild -downloadComponent MetalToolchain`。
- Windows 需要 MSVC、CMake 和 Windows SDK 中的 `fxc.exe`。如果没有自动找到，可通过 `GPUI_FXC_PATH`
  指定编译器完整路径。
- Ubuntu 需要
  `build-essential cmake pkg-config libfontconfig-dev libwayland-dev libxkbcommon-x11-dev libx11-xcb-dev libvulkan1`。
  deb 和 rpm 会声明 XKB 与 Vulkan 运行库依赖。AppImage 和 tar.gz 用户需自行确认系统具备这些库和可用的图形驱动。
  Wayland 下，窗口定位和置顶能力取决于合成器。

修改原生窗口后执行 `yarn build:ui-native`，重新启动应用以加载新进程。`yarn test:ui-native` 运行原生测试。

安装 Rust 目标、检查工具和 `wasm-pack`：

```bash
rustup target add wasm32-unknown-unknown
rustup component add rustfmt clippy
cargo install wasm-pack --version 0.15.0 --locked
```

### 安装与启动

```bash
corepack enable # 新版 node 需要使用 npm i -g corepack 安装 corepack
node scripts/prepare.ts # 仅首次检出或删除 node_modules 后运行
yarn dev
```

日常开发直接运行 `yarn dev`，启动前会自动执行准备脚本。运行期间只监听 UI 和 Electron 主进程代码。
修改 Rust、Go 或 WASM 后，重新运行 `yarn dev` 即可。

开发模式读取 `.env`、`.env.local` 和 `.env.development`。默认 Vite 端口为 `8827`；
生产模式由 Electron 加载本地 HTTPS 代理提供的页面。Agent 控制服务使用运行时分配的回环地址，
前端通过受校验的 IPC 获取地址和凭证，再直接订阅 HTTP/SSE。

### 构建与打包

在仓库根目录构建二进制和桌面应用，然后为当前系统打包。

```bash
yarn build
```

二进制和桌面应用已构建时，可以只重新打包。

```bash
yarn build:electron
```

安装包和适用的更新清单按目标输出到 `dist/release/<target>/`，例如 `dist/release/nsis/`。
Release 工作流在 Windows、Linux 和 macOS 的 x64 和 arm64 上运行 `yarn build`，再从
`dist/release-assets/` 上传附件。

### 质量检查

日常修改可先运行轻量检查。首次检出后先运行 `node scripts/prepare.ts`，生成 WASM、原生模块和跨语言类型。

```bash
yarn check:fast       # TypeScript 增量检查
yarn test:ts          # 根 Vitest projects 聚合 scripts、app、ui 和 agent 的 TypeScript 测试
yarn lint:check:ts    # Prettier 与 ESLint，只检查不写入文件
```

提交前可运行完整检查：

```bash
yarn check           # 强制重建 TypeScript 检查项目，并输出诊断统计
yarn lint:check      # TypeScript、Go 和 Rust/WASM 格式及静态检查
yarn test            # TypeScript、Go、Rust/WASM 和原生模块测试
```

TypeScript 测试由根目录 `vitest.config.ts` 聚合，包含各工作区测试。
项目保留 `vite-plugin-wasm` 的 Yarn 补丁，用于识别 Vitest 5 的插件名称。

常规 CI 安装锁定依赖，检查格式与静态分析，构建原生产物，再执行类型检查、测试及 UI/Electron bundle 构建。
`v*` 标签触发独立 Release 工作流；它在各目标平台构建安装包，上传资产后发布 Release。

## License

Copyright (C) 2025-2026 Ma-hiru

AiraMusic 基于 [AGPL-3.0](LICENSE)
开源。分发衍生作品时须以相同协议开源并提供完整源码；若通过网络向用户提供服务，还须向这些用户提供对应源码。使用第三方音乐服务时，请同时遵守相应服务条款与所在地法律法规。
