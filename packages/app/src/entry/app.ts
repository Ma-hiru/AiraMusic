import { app } from "electron";
import { MainTray } from "@/lib/tray";
import { MainAgent } from "@/inner/agent";
import { MainServices } from "@/services";
import { MainIPC } from "@mahiru/ipc/main";
import { MainDockMenu } from "@/lib/dock-menu";
import { MainDockCover } from "@/lib/dock-cover";
import { Log, runWithLogContext } from "@/lib/log";
import { MainWindowPreset } from "@/lib/window-preset";
import { MainDynamicIsland } from "@/lib/dynamic-island";
import { MainWindowCreator } from "@/lib/window-creator";
import { MainWindowManager } from "@/lib/window-manager";
import { MainScreenResolver } from "@/lib/screen-resolver";
import { MainExitCodeConstants } from "@/constants/exit-code";
import { releaseSpotlight } from "@/inner/ui-native/shortcut";
import { MainTaskBarCoverPreview } from "@/lib/taskbar-cover";
import { MainUpdater, type InstallUpdate } from "@/lib/updater";
import { ipcInit, broadcastAgentFeatureSettings } from "@/inner/ipc";
import { MainNowPlayingNotification } from "@/lib/now-playing-notification";
import {
  panelVisible,
  handleUINativeNotify,
  registerUINativeIPCSync,
  disconnectUINativeIPCSync
} from "@/inner/ui-native";

/**
 * @desc 应用实例 \
 * 管理服务编排，IPC注册，窗口管理，自定义协议等
 * */
export class MainApp {
  readonly updater = new MainUpdater();
  private _services?: MainServices;
  private _agent?: MainAgent;
  private _status: "exiting" | "running" | "initializing" = "initializing";
  private _quitting = false;
  private _renderer_exited = false;

  /** @desc 是否进入退出流程 */
  private get isExiting() {
    return this._status === "exiting";
  }

  get agent() {
    return this._agent;
  }

  get services() {
    return this._services;
  }

  /**
   * @desc 创建并启动服务 \
   * error: exit \
   * code: MainExitCodeConstants.SERVICES_RUN_ERROR
   * */
  private createServices() {
    this._services = new MainServices({
      services: ["player", "store", "ncm", "proxy"],
      onUINativeReady: () => {
        if (this.isExiting || !this._services?.uiNative) return;
        registerUINativeIPCSync((enabled) => MainNowPlayingNotification.setNativeActive(enabled));
      },
      onUINativeNotify: (data) => handleUINativeNotify(data),
      onPanic: (service, err) => {
        if (service === "ui-native") {
          disconnectUINativeIPCSync();
          releaseSpotlight();
          Log.warn("service(ui-native)", err);
          return;
        }
        // 正式版默认只写 ERROR，保留启动失败的阶段和耗时，仍允许 Web Audio 回退
        if (service === "player") {
          Log.error("service(player)", err);
          return;
        }
        // agent 服务不算致命服务
        if (service === "agent") {
          Log.warn("service(agent)", err);
          if (this._agent) broadcastAgentFeatureSettings(this._agent.getState());
          return;
        }
        Log.error(`service(${service})`, err);
        this.exit(MainExitCodeConstants.SERVICES_RUN_ERROR, `${service} service run error`);
      }
    });
    // 原生辅助窗口不阻塞主窗口。播放器则在 ready() 内完成初始化或明确回退。
    void this._services.startService("ui-native").catch(() => undefined);
    return this._services.ready();
  }

  /**
   * @desc 注册自定义协议
   * @deprecated
   * error exit \
   * code MainExitCodeConstants.REGISTER_PROTOCOL_FAILED
   * */
  private registerAppProtocol() {
    try {
      // MainProtocol.register();
    } catch (err) {
      Log.error("protocol", "failed to register app protocol", err);
      this.exit(MainExitCodeConstants.REGISTER_PROTOCOL_FAILED, "failed to register app protocol");
    }
  }

  /**
   * @desc 注册 IPC 处理函数 \
   * error： exit \
   * code： MainExitCodeConstants.REGISTER_IPC_HANDLERS_FAILED
   * */
  private registerIPCHandlers() {
    try {
      ipcInit();
    } catch (err) {
      Log.error("ipc", "failed to register ipc handlers", err);
      this.exit(
        MainExitCodeConstants.REGISTER_IPC_HANDLERS_FAILED,
        "failed to register ipc handlers"
      );
    }
  }

  /**
   * @desc 创建并显示主窗口 \
   * error: exit \
   * code: MainExitCodeConstants.LAUNCH_MAIN_RENDERER_FAILED
   * */
  private launchMainWindow() {
    try {
      let isQuitting = process.platform !== "darwin";
      const mainWindow = MainWindowCreator.create(MainWindowPreset.main);

      if (process.platform === "darwin") {
        app.addListener("activate", () => {
          const displayVisible = MainWindowManager.get("display")?.isVisible();
          const imageVisible = MainWindowManager.get("image")?.isVisible();
          const commentVisible = MainWindowManager.get("comments")?.isVisible();
          const miniMode =
            MainWindowManager.get("main")?.isVisible() === false &&
            (MainWindowManager.get("miniplayer")?.isVisible() === true || panelVisible("mini"));

          displayVisible === false && MainWindowManager.checkAndShow("display");
          imageVisible === false && MainWindowManager.checkAndShow("image");
          commentVisible === false && MainWindowManager.checkAndShow("comments");

          if (
            !miniMode ||
            (displayVisible === undefined &&
              imageVisible === undefined &&
              commentVisible === undefined)
          ) {
            MainWindowManager.checkAndShow("main");
          }
        });
      }

      mainWindow.addListener("close", (event) => {
        if (this._quitting) return;
        if (!isQuitting) {
          event.preventDefault();
          mainWindow.hide();
        }
        if (process.platform !== "darwin" && !this._renderer_exited) {
          Log.info(
            "main window close but renderer not exited, so prevent close and emit stop message to main renderer"
          );
          event.preventDefault();
          mainWindow.hide();
          void this.emitStopMessageToMainRenderer();
        }
      });
      // window/linux 触发
      mainWindow.addListener("closed", () => {
        isQuitting = true;
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
      // 已经关闭直接退出
      app.addListener("window-all-closed", () => {
        isQuitting = true;
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
      // mac 上触发 app.quit
      app.addListener("before-quit", (e) => {
        // 清理后的最终退出必须放行，包含渲染层未应答和辅助窗口还聚焦的情况。
        if (this._quitting) return Log.info("app quit due to exiting");
        const focus_window = MainWindowManager.getAll().find(([, win]) => win.isFocused());
        if (focus_window && focus_window[0] !== "main") {
          e.preventDefault();

          const [id, win] = focus_window;
          if (id === "tray") return win.blur();
          if (id === "miniplayer") return win.hide();
          focus_window[1]?.close();

          return;
        }

        isQuitting = true;
        // 清理完成前仍拦截重复的外部退出请求。
        e.preventDefault();
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
      // ipc 触发
      MainIPC.MessageChannel.listen("message_dispatch_should_close", (close) => {
        if (!close) return;
        isQuitting = true;
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
      MainIPC.MessageChannel.listen(
        "message_deliver_renderer_exited",
        (exit) => (this._renderer_exited = exit)
      );

      return mainWindow;
    } catch (err) {
      Log.error("window", "failed to launch main window", err);
      this.exit(MainExitCodeConstants.LAUNCH_MAIN_RENDERER_FAILED, "failed to launch main window");
    }
  }

  /**
   * @desc 注册系统托盘 \
   * error: log
   * */
  private registerAppTray() {
    try {
      MainTray.register();
    } catch (err) {
      Log.warn("tray", "failed to register app tray", err);
    }
  }

  /**
   * @desc 注册 Dock 菜单和播放封面（macOS） \
   * error: log
   * */
  private registerDock() {
    try {
      MainDockMenu.register();
      MainDockCover.register();
    } catch (err) {
      Log.warn("dock", "failed to register dock integration", err);
    }
  }

  /**
   * @desc 注册切歌通知（macOS） \
   * error: log
   * */
  private registerNowPlayingNotification() {
    try {
      MainNowPlayingNotification.register();
    } catch (err) {
      Log.warn("notification", "failed to register now playing notification", err);
    }
  }

  /**
   * @desc 注册系统任务栏 \
   * error: log
   * */
  private registerTaskBar() {
    // 绑定主窗口；真正的注册会延迟到窗口首次显示之后（见 electron#9049）
    try {
      MainTaskBarCoverPreview.attach();
    } catch (err) {
      Log.warn("taskbar", "failed to register app taskbar", err);
    }
  }

  /**
   * @desc 停止所有服务
   * */
  private stopAllServers() {
    return this._services?.stopAll() ?? Promise.resolve();
  }

  private emitStopMessageToMainRenderer() {
    const { promise, resolve } = Promise.withResolvers<void>();

    Log.info("quit", "emit 'message_dispatch_should_close' message");
    // 发送给renderer，监听后，main renderer会自己close自己的窗口示例（触发 window close）
    MainIPC.MessageChannel.commit({
      sender: "process",
      receiver: "main",
      type: "message_dispatch_should_close",
      data: true
    });
    setTimeout(() => {
      Log.info("quit", "exiting after commit 'message_dispatch_should_close' message");
      resolve();
    }, 2000);

    return promise;
  }

  /** 输出信息 */
  private printInfo() {
    MainScreenResolver.printScreenInfo();
  }

  /** 当前状态 */
  get status() {
    return this._status;
  }

  /** 应用初始化，
   * @desc 按照顺序执行各个步骤，步骤失败会导致应用退出， \
   * 具体退出码和原因会根据失败的步骤不同而不同 \
   * 出现内部未被捕获的错误时，退出 code 为 MainExitCodeConstants.UNCAUGHT_ERROR
   * */
  init() {
    runWithLogContext({ traceId: "entry" }, () => {
      this.printInfo(); // 打印信息

      this._status = "initializing"; // 初始化状态
      Log.info("App initializing...");

      // this.registerAppProtocol(); // 注册自定义应用协议
      // if (this.isExiting) return;
      // Log.info("App protocol registered");

      app
        .whenReady()
        .then(async () => {
          Log.info("App ready");
          this._agent = new MainAgent({ onStateChange: broadcastAgentFeatureSettings });
          this.updater.init();

          // 绑定 AppUserModelID, 多个窗口使用同一个 AppUserModelID 时，Windows 可以把它们归到同一个任务栏应用下面
          if (process.platform === "win32") {
            app.setAppUserModelId(process.env.APP_USER_MODEL_ID);
            Log.info(`App user model id is ${process.env.APP_USER_MODEL_ID}`);
          }

          this.registerIPCHandlers(); // 注册IPC
          if (this.isExiting) return;
          Log.info("App ipc handlers registered");

          await this.createServices(); // 创建服务
          if (this.isExiting) return;
          Log.info("App services created");

          this.launchMainWindow(); // 启动窗口
          if (this.isExiting) return;
          Log.info("App main window launched");

          this.registerAppTray(); // 注册托盘
          if (this.isExiting) return;
          Log.info("App tray registered");

          this.registerDock(); // 注册 Dock 菜单与播放封面（macOS）
          if (this.isExiting) return;
          Log.info("App dock integration registered");

          MainDynamicIsland.register(); // 灵动岛订阅播放状态。开关同步后再创建原生窗口

          this.registerNowPlayingNotification(); // 注册切歌通知（macOS）
          if (this.isExiting) return;
          Log.info("App now playing notification registered");

          this.registerTaskBar(); // 注册任务栏
          if (this.isExiting) return;
          Log.info("App taskbar registered");

          await this._agent.init(this._services!);
          if (this.isExiting) return;
          Log.info("App agent initialized");

          this._status = "running"; // 修改状态，完成初始化
          Log.info("App running");
          void this.updater.check();
        })
        .catch((err) => {
          if (this.isExiting) return;
          Log.error("app init", "failed to initialize app, uncaught error", err);
          this.exit(
            MainExitCodeConstants.UNCAUGHT_ERROR,
            "failed to initialize app, uncaught error"
          );
        });
    });
  }

  /** 应用退出
   * @desc 按照顺序执行各个步骤，步骤失败会记录日志，但不会阻止其他步骤的执行， \
   * 最终都会调用 app.exit(code) 退出应用 \
   * code为负数时是非正常退出，等于0为正常退出
   *
   * 退出流程：
   * ```text
   * 第一类（quit 流程）
   * before-quit 拦截 → 转入 MainApp.exit()
   * 第二类（app.exit）
   * 只有 MainApp.exit() 使用，其他意外的 process.exit 由 process.on("exit") 补充信号
   * 第三类（强杀/崩溃）
   * 无解，靠子进程的 stdin 管道 EOF 自检来进行非JS部分的清理
   * 第四类（主窗口关闭）
   * window、linux上主窗口可以关闭，且直接调用 exit 退出，mac上不会关闭，靠第一类退出流程
   * ```
   * */
  exit(code: number, reason: string, installUpdate?: InstallUpdate) {
    runWithLogContext({ traceId: "exiting" }, () => {
      if (this._status === "exiting") return;
      this._status = "exiting";
      disconnectUINativeIPCSync(true);
      releaseSpotlight();
      MainDynamicIsland.dispose();
      MainDockCover.dispose();

      // 异常退出输出错误日志
      if (code !== MainExitCodeConstants.NORMAL_EXIT) {
        Log.error("app exit", reason);
      }

      for (const [id, win] of MainWindowManager.getAll()) {
        if (id !== "main" && !win.isDestroyed()) win.close();
      }

      let finished = false;
      const deadline = setTimeout(() => {
        if (finished) return;
        finished = true;
        Log.warn("app exit", "shutdown timed out, exiting app");
        try {
          installUpdate?.("after-exit");
        } catch (error) {
          Log.error("app exit", "failed to schedule update after exit", error);
        } finally {
          app.exit(code);
        }
      }, 10_000);

      this.emitStopMessageToMainRenderer()
        .catch((error) => Log.warn("app exit", "failed to notify renderer", error))
        .then(async () => {
          try {
            await this._agent?.shutdown();
          } finally {
            await this.stopAllServers();
          }
        })
        .catch((error) => Log.warn("app exit", "failed to stop services", error))
        .finally(() => {
          if (finished) return;
          finished = true;
          clearTimeout(deadline);
          if (code === MainExitCodeConstants.NORMAL_EXIT) {
            this._quitting = true;
            // 使用 app.quit 退出才可以触发 electronmon hook,使用 code 37然后重启
            if (installUpdate) installUpdate();
            else app.quit();
          } else {
            app.exit(code);
          }
        });
    });
  }

  installUpdate() {
    if (this._status !== "running") return;
    const install = this.updater.prepareInstall();
    if (install) this.exit(MainExitCodeConstants.NORMAL_EXIT, "", install);
  }

  /** 重启应用 */
  restart(code: number, reason: string) {
    app.relaunch();
    this.exit(code, reason);
  }
}
