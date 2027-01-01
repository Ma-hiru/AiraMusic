import { app, dialog } from "electron";
import { Log } from "@/lib/log";
import { getArgFlag } from "@/utils/args";
import { MainRuntime } from "@/lib/runtime";
import { WebBrowser } from "@/lib/web-search";
import { MainPathResolver } from "@/lib/path-resolver";
import { MainWindowConstants } from "@/constants/window";
import { MainWindowManager } from "@/lib/window-manager";
import { MainScreenResolver } from "@/lib/screen-resolver";
import type { AppWindowCreatorProps } from "@/types/window";

export class MainWindowPreset {
  /**
   * 本地服务地址：开发走 Vite(http)，生产走 HTTPS 代理
   * （HTTP/2 多路复用只在 TLS 下协商）
   */
  private static origin(port: number | string) {
    return `${MainRuntime.isDev ? "http" : "https"}://localhost:${port}`;
  }

  static fatalError(message: string, error?: string) {
    Log.error({ label: "App fatalError", message, raw: error });
    dialog.showErrorBox("应用发生致命错误", `${message}\n ${error || ""}`);
    MainWindowManager.get("main")?.close();
  }

  static get login(): AppWindowCreatorProps {
    const {
      base: { width, height }
    } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.login
    );
    return {
      options: {
        width,
        height,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        title: process.env.APP_NAME + " - 登录",
        resizable: false,
        minimizable: true,
        maximizable: false,
        titleBarStyle: "hidden",
        frame: false,
        type: "toolbar",
        skipTaskbar: true,
        show: false,
        icon: MainPathResolver.appLogoPath,
        alwaysOnTop: true
      },
      id: "login",
      handleExits: "DESTROY",
      memoPos: false,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/login.html`
    };
  }

  static get image(): AppWindowCreatorProps {
    const { min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.image
    );

    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        minWidth: min.width,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        title: process.env.APP_NAME,
        resizable: true,
        titleBarStyle: "hidden",
        frame: false,
        skipTaskbar: false,
        show: false,
        center: true,
        icon: MainPathResolver.appLogoPath
      },
      id: "image",
      handleExits: "IGNORE",
      memoPos: false,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/image.html`
    };
  }

  static get lyric(): AppWindowCreatorProps {
    const { max, min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.lyric
    );
    const isDarwin = process.platform === "darwin";

    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        maxHeight: max.height,
        minWidth: min.width,
        maxWidth: max.width,
        transparent: true,
        backgroundColor: "#00000000",
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        alwaysOnTop: true,
        title: process.env.APP_NAME,
        resizable: true,
        minimizable: false,
        maximizable: false,
        fullscreen: false,
        // mac 上 titleBarStyle:"hidden" 会强制画出红绿灯，与自带关闭按钮冲突
        ...(isDarwin ? {} : { titleBarStyle: "hidden" as const }),
        frame: false,
        type: "toolbar",
        skipTaskbar: true,
        show: false,
        hasShadow: false,
        icon: MainPathResolver.appLogoPath
      },
      id: "lyric",
      handleExits: "DESTROY",
      memoPos: true,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/lyric.html`,
      onCreate: (win) => {
        if (process.platform === "darwin") win.setWindowButtonVisibility(false);
        if (process.platform === "linux") win.setAlwaysOnTop(true);
        else win.setAlwaysOnTop(true, "floating");
      }
    };
  }

  static get miniplayer(): AppWindowCreatorProps {
    const { max, min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.miniplayer
    );
    const isDarwin = process.platform === "darwin";

    return {
      options: {
        width: base.width,
        height: base.height,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        alwaysOnTop: true,
        title: process.env.APP_NAME,
        resizable: true,
        minHeight: min.height,
        maxHeight: max.height,
        minWidth: min.width,
        maxWidth: max.width,
        minimizable: false,
        maximizable: false,
        fullscreen: false,
        // mac 上 titleBarStyle:"hidden" 会强制画出红绿灯，与自带关闭按钮冲突
        ...(isDarwin ? {} : { titleBarStyle: "hidden" as const }),
        frame: false,
        type: "toolbar",
        skipTaskbar: true,
        show: false,
        icon: MainPathResolver.appLogoPath
      },
      id: "miniplayer",
      handleExits: "IGNORE",
      memoPos: true,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/mini.html`,
      onCreate: (win) => {
        // show: false 已保证初始隐藏。加载前再调用 hide() 可能阻止首帧绘制，
        // 导致从原生 Mini 切回时收不到 ready-to-show。
        if (process.platform === "darwin") win.setWindowButtonVisibility(false);
        if (process.platform === "linux") win.setAlwaysOnTop(true);
        else win.setAlwaysOnTop(true, "floating");
      }
    };
  }

  static get radio(): AppWindowCreatorProps {
    const { base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.radio
    );
    const isDarwin = process.platform === "darwin";

    return {
      options: {
        width: base.width,
        height: base.height,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        alwaysOnTop: true,
        title: process.env.APP_NAME,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreen: false,
        // mac 上 titleBarStyle:"hidden" 会强制画出红绿灯，与自带关闭按钮冲突
        ...(isDarwin ? {} : { titleBarStyle: "hidden" as const }),
        frame: false,
        type: "toolbar",
        skipTaskbar: true,
        show: false,
        icon: MainPathResolver.appLogoPath
      },
      id: "radio",
      handleExits: "IGNORE",
      memoPos: true,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/radio.html`,
      onCreate: (win) => {
        // 和 Mini 一样依靠 show: false，避免提前 hide() 阻止首帧就绪。
        if (process.platform === "darwin") win.setWindowButtonVisibility(false);
        else if (process.platform === "linux") win.setAlwaysOnTop(true);
        else win.setAlwaysOnTop(true, "floating");

        (MainRuntime.isDev || getArgFlag("devtools")) && win.webContents.openDevTools();
      }
    };
  }

  static get main(): AppWindowCreatorProps {
    const { min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.main
    );

    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        minWidth: min.width,
        title: MainWindowConstants.MAIN_WINDOW_TITLE,
        titleBarStyle: "hidden",
        webPreferences: {
          webgl: true,
          preload: MainPathResolver.preloadPath,
          backgroundThrottling: false,
          webSecurity: false
          // allowRunningInsecureContent: false
        },
        frame: false,
        show: false,
        icon: MainPathResolver.appLogoPath
      },
      memoPos: true,
      id: "main",
      handleExits: "IGNORE",
      loadURL: (port) => `${MainWindowPreset.origin(port)}`,
      onCreate: (win) => {
        win.setMenuBarVisibility(false);
        (MainRuntime.isDev || getArgFlag("devtools")) && win.webContents.openDevTools();
      }
    };
  }

  static get trayOnWindows(): AppWindowCreatorProps {
    const {
      base: { width, height }
    } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.trayOnWindows
    );
    return {
      options: {
        width,
        height,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        alwaysOnTop: true,
        title: process.env.APP_NAME,
        resizable: false,
        minimizable: false,
        maximizable: false,
        titleBarStyle: "hidden",
        frame: false,
        type: "toolbar",
        skipTaskbar: true,
        show: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        icon: MainPathResolver.appLogoPath
      },
      id: "tray",
      handleExits: "IGNORE",
      memoPos: true,
      loadURL: (port: number) => `${MainWindowPreset.origin(port)}/tray.html`
    };
  }

  static get trayOnDarwin(): AppWindowCreatorProps {
    const {
      base: { width, height }
    } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.trayOnDarwin
    );
    return {
      options: {
        width,
        height,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        alwaysOnTop: true,
        title: process.env.APP_NAME,
        resizable: false,
        minimizable: false,
        maximizable: false,
        // 不设 titleBarStyle，避免 frameless 下仍显示红绿灯按钮
        frame: false,
        // NSPanel：非激活式面板，弹出时不会切走全屏 Space、不激活 Dock
        type: "panel",
        skipTaskbar: true,
        show: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false
      },
      id: "tray",
      handleExits: "IGNORE",
      memoPos: true,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/tray.html`,
      onCreate: (win) => {
        // 菜单栏弹窗需要盖在全屏应用之上
        win.setAlwaysOnTop(true, "pop-up-menu");
        // skipTransformProcessType：避免 macOS 把进程改成 accessory，导致 Dock 图标闪一下后消失
        // 见 electron#26350
        win.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true
        });
        app.dock?.show();
      }
    };
  }

  static get about(): AppWindowCreatorProps {
    const {
      base: { width, height }
    } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.about
    );
    return {
      options: {
        width,
        height,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        alwaysOnTop: true,
        title: process.env.APP_NAME,
        resizable: false,
        minimizable: false,
        maximizable: false,
        frame: false,
        titleBarStyle: "hidden",
        type: "toolbar",
        skipTaskbar: true,
        show: false,
        transparent: false,
        hasShadow: false,
        center: true
      },
      id: "about",
      handleExits: "IGNORE",
      memoPos: false,
      loadURL: (port) => `${MainWindowPreset.origin(port)}/about.html`
    };
  }

  static get display(): AppWindowCreatorProps {
    const { min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.display
    );
    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        minWidth: min.width,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        title: "display",
        resizable: true,
        titleBarStyle: "hidden",
        frame: false,
        skipTaskbar: false,
        icon: MainPathResolver.appLogoPath
      },
      memoPos: true,
      id: "display",
      handleExits: "IGNORE",
      loadURL: (port) => `${MainWindowPreset.origin(port)}/display.html`,
      onCreate: (win) => {
        (MainRuntime.isDev || getArgFlag("devtools")) && win.webContents.openDevTools();
      }
    };
  }

  static get comments(): AppWindowCreatorProps {
    const { max, min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.comments
    );
    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        maxHeight: max.height,
        minWidth: min.width,
        maxWidth: max.width,
        fullscreen: false,
        maximizable: false,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        title: "comments",
        resizable: true,
        titleBarStyle: "hidden",
        frame: false,
        skipTaskbar: false,
        icon: MainPathResolver.appLogoPath
      },
      memoPos: true,
      id: "comments",
      handleExits: "IGNORE",
      loadURL: (port) => `${MainWindowPreset.origin(port)}/comments.html`,
      onCreate: (win) => {
        (MainRuntime.isDev || getArgFlag("devtools")) && win.webContents.openDevTools();
      }
    };
  }

  static get agent(): AppWindowCreatorProps {
    const { min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.agent
    );
    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        minWidth: min.width,
        webPreferences: {
          preload: MainPathResolver.preloadPath
        },
        title: "agent",
        resizable: true,
        titleBarStyle: "hidden",
        frame: false,
        skipTaskbar: false,
        icon: MainPathResolver.appLogoPath
      },
      memoPos: true,
      id: "agent",
      handleExits: "IGNORE",
      loadURL: (port) => `${MainWindowPreset.origin(port)}/agent.html`,
      onCreate: (win) => {
        (MainRuntime.isDev || getArgFlag("devtools")) && win.webContents.openDevTools();
        win.once("closed", () => WebBrowser.close());
      }
    };
  }

  static external(title: string, url: string): AppWindowCreatorProps {
    const { min, base } = MainScreenResolver.primary.adaptiveWindowSizePreset(
      MainWindowConstants.WINDOW_BASE_SIZE.external
    );

    return {
      options: {
        width: base.width,
        height: base.height,
        minHeight: min.height,
        minWidth: min.width,
        title: title || process.env.APP_NAME,
        resizable: true,
        minimizable: true,
        maximizable: true,
        frame: true,
        autoHideMenuBar: true,
        icon: MainPathResolver.appLogoPath
      },
      id: "external",
      handleExits: "DESTROY",
      memoPos: true,
      loadURL: () => url
    };
  }

  static get(type: WindowType) {
    if (type === "all" || type === "tray" || type === "external" || type === "process") {
      return null;
    }
    return this[type];
  }
}
