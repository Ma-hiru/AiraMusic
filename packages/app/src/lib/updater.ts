/**
 * Windows NSIS 和 Linux deb、rpm 有清单及匹配的附件时通过 electron-updater 检查、下载。
 * Windows 启动校验后的安装程序，deb 和 rpm 由 electron-updater 安装。AppImage 走发布页。
 * 手动更新通过 GitHub Releases 查找附件：Windows、macOS 下载后退出并打开安装包；
 * Linux 无法自动更新时直接打开发布页。无新版或无匹配附件时同样打开发布页。
 * 启动时只检查版本，下载与退出安装都由用户点击新版按钮触发。
 */
import { app } from "electron";
import { readFileSync } from "node:fs";
import { extname, basename } from "node:path";
import { UpdateLog } from "@/lib/log";
import { MainIPC } from "@mahiru/ipc/main";
import { MainPathResolver } from "@/lib/path-resolver";
import { type UpdateInstallPlan, scheduleUpdateAfterExit } from "@/lib/update-handoff";
import electronUpdater, { type AppUpdater } from "electron-updater";
import type { AppUpdateState } from "@mahiru/ipc/types";

import {
  nsisInstallArgs,
  checkReleaseUpdate,
  type ReleaseUpdate,
  pruneManualInstallers,
  openInstallerAfterQuit,
  downloadManualInstaller,
  openReleaseOnInstallError
} from "./manual-updater";

function errorReason(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0]?.trim() || "未知错误";
}

export type InstallUpdate = (mode?: "after-exit") => void;

export class MainUpdater {
  private updater?: AppUpdater;
  private packageType = "";
  private releaseUpdate: null | ReleaseUpdate = null;
  private installerPath?: string;
  private initialized = false;
  private revision = 0;
  private _state: AppUpdateState = { status: "idle" };

  get state() {
    return this._state;
  }

  private setState(state: AppUpdateState) {
    this._state = { ...state, revision: ++this.revision };
    // main 和 display 共用状态。序号用于避免较早的 IPC 响应覆盖较新的广播。
    MainIPC.MessageChannel.commitAll({
      sender: "process",
      type: "message_deliver_app_update",
      data: this._state
    });
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    if (!app.isPackaged) {
      UpdateLog.info("updater init", "development build, release check only");
      return;
    }
    void pruneManualInstallers();

    try {
      const packageType = readFileSync(MainPathResolver.packageType, "utf8").trim();
      if (!packageType) {
        UpdateLog.info("updater init", "unknown package type, using GitHub Releases");
        return;
      }
      this.packageType = packageType;
      UpdateLog.info(
        "updater init",
        `platform=${process.platform}, arch=${process.arch}, package=${packageType}`
      );

      let updater: AppUpdater;
      if (process.platform === "win32" && packageType === "nsis") {
        updater = new electronUpdater.NsisUpdater();
      } else if (process.platform === "linux" && packageType === "deb") {
        updater = new electronUpdater.DebUpdater();
      } else if (process.platform === "linux" && packageType === "rpm") {
        updater = new electronUpdater.RpmUpdater();
      } else {
        UpdateLog.info("updater init", "using GitHub Releases");
        return;
      }

      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.allowPrerelease = false;
      updater.disableWebInstaller = true;
      updater.on("error", (error) => UpdateLog.error("updater", error));
      updater.on("download-progress", ({ percent }) => this.setDownloadProgress(percent));
      // 差分失败回退全量是预期分支，electron-updater 用 warn 打印；
      // 默认 console 输出会被日志系统计成 ERROR，这里按原级别转发。
      updater.logger = {
        info: (message) => UpdateLog.info("updater", String(message)),
        warn: (message) => UpdateLog.warn("updater", String(message)),
        error: (message) => UpdateLog.error("updater", String(message))
      };
      this.updater = updater;
      UpdateLog.info("updater init", "using", updater.constructor.name);
    } catch (error) {
      UpdateLog.warn(
        "updater init",
        `failed to initialize, using GitHub Releases: ${errorReason(error)}`
      );
    }
  }

  private setDownloadProgress(percent: number) {
    const state = this._state;
    const rounded = Math.min(100, Math.max(0, Math.floor(percent)));
    if (state.status === "downloading" && Number.isFinite(rounded) && rounded !== state.percent) {
      if (Math.floor(rounded / 25) > Math.floor(state.percent / 25)) {
        UpdateLog.info("updater download", `version=${state.version}, progress=${rounded}%`);
      }
      this.setState({ ...state, percent: rounded });
    }
  }

  private async canAutoUpdate(version: string, installerName: string) {
    const { updater } = this;
    if (!updater) {
      UpdateLog.info("updater check", "no updater for this package");
      return false;
    }

    UpdateLog.info("updater check", "checking manifest with", updater.constructor.name);
    let timer: undefined | ReturnType<typeof setTimeout>;
    try {
      // 版本已经由发布页确认。即使 updater 卡在取清单，也要尽快给出可用的更新入口。
      const result = await Promise.race([
        updater.checkForUpdates(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("自动更新清单检查超时")), 10_000);
        })
      ]);
      if (!result?.isUpdateAvailable) {
        UpdateLog.info("updater check", "manifest reports no update", version);
        return false;
      }
      if (result.updateInfo.version !== version) {
        UpdateLog.info(
          "updater check",
          `version mismatch: manifest=${result.updateInfo.version}, release=${version}`
        );
        return false;
      }
      const { path, files, sha512 } = result.updateInfo;
      // 标准清单使用 files，旧清单使用 path。安装包名与正式版附件一致才允许自动更新。
      const extension = extname(installerName).toLowerCase();
      const installer = files?.find((file) => file.url.toLowerCase().endsWith(extension));
      const matched = files?.length
        ? installer?.url === installerName && Boolean(installer.sha512)
        : path === installerName && Boolean(sha512);
      if (!matched) {
        UpdateLog.info("updater check", `installer missing from manifest: ${installerName}`);
      }
      return matched;
    } catch (error) {
      UpdateLog.warn("updater check", "automatic updates unavailable", error);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async check() {
    const { state } = this;
    const retryRelease = state.status === "available" && state.action === "release";
    if (!retryRelease && !["idle", "current", "error"].includes(state.status)) return;

    this.setState({ status: "checking" });
    this.releaseUpdate = null;
    try {
      const update = await checkReleaseUpdate(this.packageType);
      const { action, version, releaseUrl, releaseNotes } = update;
      if (action === "current") {
        UpdateLog.info("updater check", "no update available");
        this.setState({ status: "current", version, releaseNotes, releaseUrl });
      } else {
        this.releaseUpdate = update;
        const { asset } = update;
        // 只有匹配到附件才可能走自动更新；Linux 的 release 也可能带附件（用于校验）
        const automatic = asset ? await this.canAutoUpdate(version, asset.name) : false;
        const nextAction = automatic ? "download" : action;
        UpdateLog.info("updater check", `version=${version}, action=${nextAction}`);
        this.setState({
          status: "available",
          version,
          releaseNotes,
          releaseUrl,
          action: nextAction
        });
      }
    } catch (error) {
      UpdateLog.warn("updater check", error);
      const reason = errorReason(error);
      // 重新检查可能遇到断网等异常，已确认的新版和发布页仍然可用。
      this.setState(
        retryRelease ? { ...state, error: reason } : { status: "error", error: reason }
      );
    }
  }

  async download() {
    const { state, updater, releaseUpdate } = this;
    if (state.status !== "available") return;
    const automatic = state.action === "download" && updater;
    const manual = releaseUpdate?.action === "open-installer" ? releaseUpdate.asset : undefined;
    if (state.action === "release" || (!automatic && !manual)) return;

    const { version, releaseUrl, releaseNotes } = state;
    const details = { version, releaseNotes, releaseUrl };
    this.installerPath = undefined;
    UpdateLog.info("updater download", `starting version=${version}, action=${state.action}`);
    this.setState({ ...details, status: "downloading", percent: 0 });
    let failure: unknown;
    try {
      if (automatic) {
        try {
          const files = await automatic.downloadUpdate();
          this.installerPath = files.find((file) => basename(file) === releaseUpdate?.asset?.name);
          if (!this.installerPath) throw new Error("未找到已校验的安装包");
          this.setState({ ...details, status: "downloaded", action: "install" });
          return;
        } catch (error) {
          failure = error;
          UpdateLog.warn("updater download", "automatic download failed", error);
        }
      }
      if (manual) {
        if (automatic) {
          UpdateLog.info("updater download", "retrying with the release installer", manual.name);
          this.setState({ ...details, status: "downloading", percent: 0 });
        }
        this.installerPath = await downloadManualInstaller(manual, (percent) =>
          this.setDownloadProgress(percent)
        );
        this.setState({ ...details, status: "downloaded", action: "open-installer" });
        return;
      }
    } catch (error) {
      failure = error;
    } finally {
      if (this.state.status === "downloaded") {
        UpdateLog.info("updater download", "ready to install", version);
      }
    }
    UpdateLog.warn("updater download", "using release page", failure);
    this.setState({
      ...details,
      status: "available",
      action: "release",
      error: errorReason(failure)
    });
  }

  prepareInstall(): undefined | InstallUpdate {
    const { state, updater, installerPath, releaseUpdate } = this;
    if (state.status !== "downloaded" || !releaseUpdate || !installerPath) return;
    if (state.action === "install" && !updater) return;

    const target = state.action === "open-installer" ? "open" : this.packageType;
    if (target !== "open" && target !== "nsis" && target !== "deb" && target !== "rpm") return;
    const { version, releaseUrl, releaseNotes } = releaseUpdate;
    const plan: UpdateInstallPlan = {
      target,
      file: installerPath,
      releaseUrl,
      runAfterInstall: updater?.autoRunAppAfterInstall ?? false
    };

    this.setState({ version, releaseNotes, releaseUrl, status: "installing" });
    return (mode) => {
      if (mode === "after-exit") {
        scheduleUpdateAfterExit(plan);
        return;
      }
      if (target === "open") {
        openInstallerAfterQuit(installerPath, releaseUrl);
        return;
      }
      if (target === "nsis") {
        openInstallerAfterQuit(installerPath, releaseUrl, nsisInstallArgs(plan.runAfterInstall));
        return;
      }

      if (!updater) return;
      let recovered = false;
      const onError = (error: unknown) => {
        if (recovered) return;
        recovered = true;
        UpdateLog.warn("updater install", "automatic handoff failed", error);
        void openReleaseOnInstallError(releaseUrl, error).finally(() => app.quit());
      };
      updater.once("error", onError);
      try {
        UpdateLog.info("updater install", "calling quitAndInstall", state.version);
        updater.quitAndInstall();
      } catch (error) {
        updater.removeListener("error", onError);
        onError(error);
      }
    };
  }
}
