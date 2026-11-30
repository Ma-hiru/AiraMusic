/**
 * 读取 GitHub Releases 的正式版和附件。Windows、macOS 可以下载并打开安装包；
 * Linux 只负责匹配附件，安装由 electron-updater 完成，无法自动更新时打开发布页。
 * 成功下载的手动安装包保存在应用缓存中，启动时清理超过保留期的安装包。
 */
import { z } from "zod";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { gt, valid, prerelease } from "semver";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { app, net, shell, dialog } from "electron";
import { join, dirname, basename } from "node:path";
import { rm, stat, mkdir, rename, utimes, mkdtemp, readdir } from "node:fs/promises";
import { UpdateLog } from "@/lib/log";
import type { ReadableStream } from "node:stream/web";

const repository = "Ma-hiru/AiraMusic";
const releasesUrl = `https://github.com/${repository}/releases`;
const installerDirectoryPrefix = "AiraMusic-update-";
const installerRetentionMs = 7 * 24 * 60 * 60 * 1000;
const assetSchema = z.object({
  name: z.string(),
  size: z.number().int().nonnegative(),
  digest: z.string().nullish()
});
const releaseSchema = z.object({
  tag_name: z.string(),
  body: z.string().nullish().catch(null),
  assets: z.array(z.unknown()).catch([])
});

type InstallerAsset = { url: string } & z.infer<typeof assetSchema>;
type ReleaseDetails = { version: string; releaseUrl?: string; releaseNotes?: string };

export type ReleaseUpdate = ReleaseDetails & { releaseUrl: string } & (
    | { action: "release"; asset?: InstallerAsset }
    | { asset: InstallerAsset; action: "open-installer" }
  );
type ReleaseCheck = ReleaseUpdate | (ReleaseDetails & { action: "current" });

const linuxPackages = new Map([
  ["appimage", "AppImage"],
  ["deb", "deb"],
  ["rpm", "rpm"],
  ["tar.gz", "tar.gz"]
]);

function installerSuffix(packageType: string) {
  const { arch, platform } = process;
  if (!app.isPackaged || (arch !== "x64" && arch !== "arm64")) return;
  if (platform === "darwin") return `mac_${arch}.dmg`;
  if (platform === "win32") {
    if (packageType === "msi") return `win_${arch}.msi`;
    if (packageType === "nsis") return `win_${arch}.exe`;
  }
  if (platform === "linux") {
    const extension = linuxPackages.get(packageType);
    if (extension) return `linux_${arch}.${extension}`;
  }
}

async function fetchRelease(path: string) {
  const response = await net.fetch(`https://api.github.com/repos/${repository}/releases/${path}`, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) throw new Error(`GitHub Releases HTTP ${response.status}`);
  return releaseSchema.parse(await response.json());
}

async function fetchLatestRelease() {
  UpdateLog.info("updater release", "checking GitHub Releases", repository);
  try {
    return await fetchRelease("latest");
  } catch (apiError) {
    // API 限流或异常时，仍可从 GitHub 公开发布页确认版本。此路径只提供发布页入口。
    UpdateLog.warn(
      "updater release",
      "release API unavailable, checking latest release redirect",
      apiError
    );
    try {
      const response = await net.fetch(`${releasesUrl}/latest`, {
        method: "HEAD",
        signal: AbortSignal.timeout(8_000)
      });
      if (!response.ok) throw new Error(`GitHub 发布页 HTTP ${response.status}`);
      const tagPrefix = `${releasesUrl}/tag/`;
      if (!response.url.startsWith(tagPrefix)) throw new Error("GitHub 发布页未返回正式版标签");
      return { tag_name: decodeURIComponent(response.url.slice(tagPrefix.length)), assets: [] };
    } catch (pageError) {
      const apiReason = apiError instanceof Error ? apiError.message : String(apiError);
      const pageReason = pageError instanceof Error ? pageError.message : String(pageError);
      throw new Error(`${apiReason}，${pageReason}`);
    }
  }
}

export async function checkReleaseUpdate(packageType: string): Promise<ReleaseCheck> {
  const release = await fetchLatestRelease();
  const version = release.tag_name.replace(/^v/, "");
  if (!valid(version) || prerelease(version)) {
    throw new Error(`Invalid stable release version: ${release.tag_name}`);
  }
  const currentVersion = app.getVersion();
  UpdateLog.info("updater release", `installed=${currentVersion}, latest=${version}`);

  const tag = encodeURIComponent(release.tag_name);
  const details = {
    version,
    releaseNotes: release.body?.trim() || undefined,
    releaseUrl: `${releasesUrl}/tag/${tag}`
  };
  if (!gt(version, currentVersion)) {
    if (version === currentVersion) return { ...details, action: "current" };

    // 已安装的可能是较新的测试版。按当前版本查日志，避免显示旧版的内容。
    const currentTag = encodeURIComponent(`v${currentVersion}`);
    try {
      const installed = await fetchRelease(`tags/${currentTag}`);
      return {
        action: "current",
        version: currentVersion,
        releaseNotes: installed.body?.trim() || undefined,
        releaseUrl: `${releasesUrl}/tag/${currentTag}`
      };
    } catch (error) {
      UpdateLog.info(
        "updater release",
        "installed version notes unavailable",
        currentVersion,
        error
      );
      return { action: "current", version: currentVersion };
    }
  }

  const suffix = installerSuffix(packageType);
  if (!suffix) return { ...details, action: "release" };
  const name = `AiraMusic_${version}_${suffix}`;
  for (const rawAsset of release.assets) {
    const result = assetSchema.safeParse(rawAsset);
    if (!result.success || result.data.name !== name || result.data.size <= 0) continue;
    UpdateLog.info("updater release", "matched installer", name);
    const asset = {
      ...result.data,
      url: `${releasesUrl}/download/${tag}/${encodeURIComponent(name)}`
    };
    if (process.platform !== "linux") return { ...details, action: "open-installer", asset };
    // Linux 的附件供 electron-updater 校验。无法自动安装时使用发布页。
    return { ...details, action: "release", asset };
  }
  UpdateLog.info("updater release", "no matching installer", name);
  return { ...details, action: "release" };
}

function installerCachePath() {
  return join(app.getPath("userData"), "update-installers");
}

export async function pruneManualInstallers() {
  const cache = installerCachePath();
  const expiresBefore = Date.now() - installerRetentionMs;
  try {
    for (const entry of await readdir(cache, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(installerDirectoryPrefix)) continue;
      const directory = join(cache, entry.name);
      try {
        if ((await stat(directory)).mtimeMs < expiresBefore) {
          await rm(directory, { recursive: true, force: true });
          UpdateLog.info("updater cleanup", "removed expired installer", directory);
        }
      } catch (error) {
        UpdateLog.warn("updater cleanup", directory, error);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      UpdateLog.warn("updater cleanup", cache, error);
    }
  }
}

export async function downloadManualInstaller(
  asset: InstallerAsset,
  onProgress: (percent: number) => void
) {
  const cache = installerCachePath();
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(cache, installerDirectoryPrefix));
  const file = join(directory, asset.name);
  const partial = `${file}.part`;
  try {
    const response = await net.fetch(asset.url, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`安装包下载 HTTP ${response.status}`);

    const hash = createHash("sha256");
    let received = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > asset.size) return callback(new Error("安装包超过发布附件标注的大小"));
        hash.update(chunk);
        onProgress((received / asset.size) * 100);
        callback(null, chunk);
      }
    });
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
      meter,
      createWriteStream(partial, { flags: "wx" })
    );

    const digest = `sha256:${hash.digest("hex")}`;
    if (received !== asset.size || (asset.digest && digest !== asset.digest.toLowerCase())) {
      throw new Error("安装包大小或 SHA-256 与发布附件不符");
    }
    await rename(partial, file);
    UpdateLog.info("updater download", "verified installer", file, received);
    return file;
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch((cleanupError) => {
      UpdateLog.warn("updater cleanup", cleanupError);
    });
    throw error;
  }
}

export async function openReleaseOnInstallError(releaseUrl: string, error: unknown) {
  UpdateLog.error("updater install", "opening release page", error);
  try {
    await shell.openExternal(releaseUrl);
  } catch (openError) {
    UpdateLog.error("updater install", "failed to open release page", openError);
    dialog.showErrorBox("更新安装失败", `请从发布页下载安装包\n${releaseUrl}`);
  }
}

export function nsisInstallArgs(runAfterInstall: boolean) {
  return runAfterInstall ? ["--updated", "--force-run"] : ["--updated"];
}

export async function launchInstaller(file: string, nsisArgs?: string[]) {
  if (nsisArgs) {
    // 缓存可能在下载后被删除。仅启动仍然存在的、已经由 NSIS updater 校验的安装包。
    if (!(await stat(file)).isFile()) throw new Error("Windows 安装包已不可用");
    try {
      await new Promise<void>((resolve, reject) => {
        const installer = spawn(file, nsisArgs, { detached: true, stdio: "ignore" });
        installer.once("error", reject);
        installer.once("spawn", () => {
          installer.unref();
          resolve();
        });
      });
      return;
    } catch (error) {
      UpdateLog.warn("updater install", "NSIS launch failed, trying shell.openPath", error);
    }
  } else {
    const directory = dirname(file);
    if (
      basename(directory).startsWith(installerDirectoryPrefix) &&
      dirname(directory) === installerCachePath()
    ) {
      // shell.openPath 返回时系统可能还在读取文件。交接时刷新保留期，避免下次启动过早清理。
      const now = new Date();
      await utimes(directory, now, now).catch((error) => {
        UpdateLog.warn("updater cleanup", "could not refresh installer retention", error);
      });
    }
  }
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
}

export function openInstallerAfterQuit(file: string, releaseUrl: string, nsisArgs?: string[]) {
  // 此时窗口已经关闭，短暂保留进程以接收系统打开安装包的结果。
  app.once("will-quit", (event) => {
    event.preventDefault();
    UpdateLog.info("updater install", "opening installer", file);
    void launchInstaller(file, nsisArgs)
      .catch((error) => openReleaseOnInstallError(releaseUrl, error))
      .finally(() => app.quit());
  });
  app.quit();
}
