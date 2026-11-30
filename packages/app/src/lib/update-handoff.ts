/**
 * 更新清理超时后，用 Electron 的 relaunch 把已经下载的安装包交给下一进程。
 * 安装任务只读一次，旧进程退出后才执行，不启动窗口或服务。
 */
import { z } from "zod";
import { app } from "electron";
import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, dirname, extname, isAbsolute } from "node:path";
import { rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";
import { UpdateLog } from "@/lib/log";
import electronUpdater from "electron-updater";

import { launchInstaller, nsisInstallArgs, openReleaseOnInstallError } from "./manual-updater";

export const updateHandoffSwitch = "aira-install-after-exit";

const planSchema = z.object({
  target: z.enum(["open", "nsis", "deb", "rpm"]),
  file: z.string().refine(isAbsolute),
  releaseUrl: z.string().startsWith("https://github.com/Ma-hiru/AiraMusic/releases/tag/"),
  runAfterInstall: z.boolean()
});

export type UpdateInstallPlan = z.infer<typeof planSchema>;

function planPath(id: string) {
  return join(app.getPath("userData"), "update-handoff", `${id}.json`);
}

function applicationArgs() {
  const flag = `--${updateHandoffSwitch}`;
  return process.argv.slice(1).filter((arg) => arg !== flag && !arg.startsWith(`${flag}=`));
}

export function scheduleUpdateAfterExit(plan: UpdateInstallPlan) {
  const id = randomUUID();
  const file = planPath(id);
  mkdirSync(dirname(file), { mode: 0o700, recursive: true });
  writeFileSync(file, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
  try {
    app.relaunch({ args: [`--${updateHandoffSwitch}=${id}`, ...applicationArgs()] });
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}

class CachedInstaller extends DownloadedUpdateHelper {
  constructor(private readonly path: string) {
    super(dirname(path));
  }

  override get file() {
    return this.path;
  }
}

const installOptions = { isSilent: false, isForceRunAfter: false, isAdminRightsRequired: false };

// 新进程复用旧进程已校验的文件，以及库原有的包管理器和授权处理。
class CachedDebUpdater extends electronUpdater.DebUpdater {
  installCached(file: CachedInstaller) {
    this.downloadedUpdateHelper = file;
    return this.doInstall(installOptions);
  }
}

class CachedRpmUpdater extends electronUpdater.RpmUpdater {
  installCached(file: CachedInstaller) {
    this.downloadedUpdateHelper = file;
    return this.doInstall(installOptions);
  }
}

function installLinuxPackage(target: "deb" | "rpm", file: string) {
  const updater = target === "deb" ? new CachedDebUpdater() : new CachedRpmUpdater();
  let failure: unknown;
  updater.logger = UpdateLog;
  updater.on("error", (error) => (failure = error));
  if (!updater.installCached(new CachedInstaller(file))) {
    throw failure ?? new Error("无法安装已下载的 Linux 安装包");
  }
}

async function executePlan({ file, target, runAfterInstall }: UpdateInstallPlan) {
  const extension = extname(file).toLowerCase();
  const platform = process.platform;
  if (target === "open") {
    if (
      (platform === "darwin" && extension === ".dmg") ||
      (platform === "win32" && [".exe", ".msi"].includes(extension))
    ) {
      await launchInstaller(file);
      return;
    }
  } else if (target === "nsis" && platform === "win32" && extension === ".exe") {
    await launchInstaller(file, nsisInstallArgs(runAfterInstall));
    return;
  } else if (
    platform === "linux" &&
    (target === "deb" || target === "rpm") &&
    extension === `.${target}`
  ) {
    if (!(await stat(file)).isFile()) throw new Error("已下载的安装包不可用");
    installLinuxPackage(target, file);
    // 清除本次交接参数，启动常规应用实例。
    if (runAfterInstall) app.relaunch({ args: applicationArgs() });
    return;
  }
  throw new Error("安装任务与平台或安装包类型不匹配");
}

export async function runUpdateAfterExit(id: string) {
  let plan: undefined | UpdateInstallPlan;
  try {
    if (!z.uuid().safeParse(id).success) throw new Error("无效的更新任务");
    const file = planPath(id);
    const json = readFileSync(file, "utf8");
    // 只有成功消费任务的进程可以执行安装。
    rmSync(file);
    plan = planSchema.parse(JSON.parse(json));
    await app.whenReady();
    UpdateLog.info("updater install", "continuing after forced exit", plan.target, plan.file);
    await executePlan(plan);
  } catch (error) {
    if (plan) await openReleaseOnInstallError(plan.releaseUrl, error);
    else UpdateLog.error("updater install", "failed to read the update handoff", error);
  } finally {
    app.exit();
  }
}
