import { app } from "electron";
import { MainTray } from "@/lib/tray";
import { MainAgent } from "@/inner/agent";
import { MainPlayer } from "@/lib/player";
import { MainServices } from "@/services";
import { MainIPC } from "@mahiru/ipc/main";
import { MainDockMenu } from "@/lib/dock-menu";
import { Log, runWithLogContext } from "@/lib/log";
import { MainWindowManager } from "@/lib/window-manager";
import { MainScreenResolver } from "@/lib/screen-resolver";
import { MainWindowLifecycle } from "@/lib/window-lifecycle";
import { MainExitCodeConstants } from "@/constants/exit-code";
import { MainTaskBarCoverPreview } from "@/lib/taskbar-cover";
import { ipcInit, broadcastAgentFeatureSettings } from "@/inner/ipc";
import { MainNowPlayingNotification } from "@/lib/now-playing-notification";
import type ProxyService from "@/services/proxy";
import type PlayerService from "@/services/player";

/**
 * @desc 应用实例 \
 * 管理服务编排，IPC注册，窗口管理，自定义协议等
 * */
export class MainApp {
  private _services?: MainServices;
  private _agent?: MainAgent;
  private _status: "exiting" | "running" | "initializing" = "initializing";
  private _quitting = false;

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
  private async createServices() {
    this._services = new MainServices({
      services: ["store", "ncm", "proxy"],
      onPanic: (service, err) => {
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
    await this._services.ready();
    if (this.isExiting) return;
    await this._services.startService("player");
    const player = this._services.getInstance("player") as PlayerService;
    const proxy = this._services.getInstance("proxy") as ProxyService;
    await proxy.setPlayerPort(player.boundPort);
    MainPlayer.client = player.client;
    MainPlayer.onError = (error) => Log.warn("player controls", error);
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
      // 主窗口非预期关闭时（例如渲染进程被外部销毁）走应用退出流程
      MainWindowLifecycle.setCloseHandler(() => this.exit(MainExitCodeConstants.NORMAL_EXIT, ""));
      MainWindowLifecycle.launch();

      if (process.platform === "darwin") {
        app.addListener("activate", () => MainWindowManager.checkAndShow("main"));
      }
      // 主窗口通常隐藏。真正退出时由 App 统一关闭窗口与音频服务。
      // 省内存模式释放主窗口属于预期行为，此时应用继续驻留托盘。
      app.addListener("window-all-closed", () => {
        if (MainWindowLifecycle.isReleased) {
          Log.info("window", "main window released by memory save mode, keep app running");
          return;
        }
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
      // mac 上触发 app.quit
      app.addListener("before-quit", (e) => {
        const focus_window = MainWindowManager.getAll().find(([, win]) => win.isFocused());
        if (focus_window && focus_window[0] !== "main") {
          e.preventDefault();

          const [id, win] = focus_window;
          if (id === "tray") return win.blur();
          if (id === "miniplayer") return win.hide();
          focus_window[1]?.close();

          return;
        }

        MainWindowLifecycle.beginQuit();
        // 正常退出使用quit，避免再次触发，不使用isExiting是因为防止退出时外部二次触发，导致这里直接关闭
        if (this._quitting) return Log.info("app quit due to exiting");
        e.preventDefault();
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
      // ipc 触发
      MainIPC.MessageChannel.listen("message_dispatch_should_close", (close) => {
        if (!close) return;
        MainWindowLifecycle.beginQuit();
        this.exit(MainExitCodeConstants.NORMAL_EXIT, "");
      });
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
   * @desc 注册 Dock 菜单（macOS） \
   * error: log
   * */
  private registerDockMenu() {
    try {
      MainDockMenu.register();
    } catch (err) {
      Log.warn("dock", "failed to register dock menu", err);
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
    // 通知 renderer 释放连接，Rust 的队列与历史由主进程停止 sidecar 时落盘。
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

          this.registerDockMenu(); // 注册 Dock 菜单（macOS）
          if (this.isExiting) return;
          Log.info("App dock menu registered");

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
   * 关闭主窗口只隐藏它，音频服务继续向其它窗口提供播放。
   * 开启省内存模式后，隐藏 10s 会释放主窗口，再次显示时重建，应用继续驻留托盘。
   * ```
   * */
  exit(code: number, reason: string) {
    runWithLogContext({ traceId: "exiting" }, () => {
      if (this._status === "exiting") return;
      this._status = "exiting";
      // 停止省内存模式的延迟释放，并放行主窗口关闭
      MainWindowLifecycle.beginQuit();
      // 先暂停播放：退出流程会等待渲染层释放连接，不暂停会让音频多响约 2s
      const pausing = MainPlayer.client
        ? MainPlayer.execute({ type: "pause" }).catch((error) =>
            Log.warn("app exit", "failed to pause playback", error)
          )
        : Promise.resolve();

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
        app.exit(code);
      }, 10_000);

      this.emitStopMessageToMainRenderer()
        .catch((error) => Log.warn("app exit", "failed to notify renderer", error))
        // 确保暂停已经下发，再停止音频服务
        .then(() => pausing)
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
            app.quit();
          } else {
            app.exit(code);
          }
        });
    });
  }

  /** 重启应用 */
  restart(code: number, reason: string) {
    app.relaunch();
    this.exit(code, reason);
  }
}
