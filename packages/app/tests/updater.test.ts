import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync, mkdtempSync, writeFileSync } from "node:fs";
import { MainUpdater } from "@mahiru/app/lib/updater";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  selectUpdater: vi.fn(),
  checkReleaseUpdate: vi.fn(),
  downloadInstaller: vi.fn(),
  pruneInstallers: vi.fn(),
  openInstaller: vi.fn(),
  openRelease: vi.fn(),
  scheduleInstall: vi.fn(),
  quit: vi.fn()
}));

vi.mock("electron", () => ({
  app: { isPackaged: true, quit: mocks.quit }
}));
vi.mock("@mahiru/ipc/main", () => ({
  MainIPC: { MessageChannel: { commit: vi.fn(), commitAll: vi.fn() } }
}));
vi.mock("@/lib/log", () => ({ UpdateLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/manual-updater", () => ({
  checkReleaseUpdate: mocks.checkReleaseUpdate,
  nsisInstallArgs: (runAfter: boolean) => (runAfter ? ["--updated", "--force-run"] : ["--updated"]),
  downloadManualInstaller: mocks.downloadInstaller,
  pruneManualInstallers: mocks.pruneInstallers,
  openInstallerAfterQuit: mocks.openInstaller,
  openReleaseOnInstallError: mocks.openRelease
}));
vi.mock("@/lib/update-handoff", () => ({ scheduleUpdateAfterExit: mocks.scheduleInstall }));
vi.mock("@/lib/path-resolver", () => ({
  MainPathResolver: {
    get packageType() {
      return join(resources, "package-type");
    }
  }
}));
vi.mock("electron-updater", async () => {
  const { EventEmitter } = await import("node:events");
  class Updater extends EventEmitter {
    autoRunAppAfterInstall = true;
    checkForUpdates = mocks.check;
    downloadUpdate = mocks.download;
    quitAndInstall = mocks.install;
  }

  function updaterFor(packageType: string) {
    return class extends Updater {
      constructor() {
        super();
        mocks.selectUpdater(packageType);
      }
    };
  }

  return {
    default: {
      NsisUpdater: updaterFor("nsis"),
      AppImageUpdater: updaterFor("appimage"),
      DebUpdater: updaterFor("deb"),
      RpmUpdater: updaterFor("rpm")
    }
  };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let resources: string;
const version = "1.6.1";
const releaseUrl = `https://github.com/Ma-hiru/AiraMusic/releases/tag/v${version}`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APPIMAGE", "");
  resources = mkdtempSync(join(tmpdir(), "aira-updater-"));
});

afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  rmSync(resources, { recursive: true, force: true });
});

it.each([
  ["win32", "msi", ""],
  ["win32", "", ""],
  ["win32", "deb", ""],
  ["linux", "tar.gz", "/tmp/AiraMusic.AppImage"],
  ["linux", "appimage", "/tmp/AiraMusic.AppImage"],
  ["darwin", "dmg", ""],
  ["darwin", "zip", ""]
])("uses release checks for %s/%s", async (platform, packageType, appImage) => {
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
  vi.stubEnv("APPIMAGE", appImage);
  if (packageType) writeFileSync(join(resources, "package-type"), packageType);
  mocks.checkReleaseUpdate.mockResolvedValue({
    version,
    releaseUrl,
    action: "release",
    asset: packageType === "appimage" ? { name: "AiraMusic.AppImage" } : undefined
  });
  writeFileSync(join(resources, "app-update.yml"), "channel: latest-win-arm64");

  const updater = new MainUpdater();
  updater.init();
  await updater.check();
  expect(updater.state).toMatchObject({ status: "available", version, action: "release" });
  expect(mocks.checkReleaseUpdate).toHaveBeenCalledExactlyOnceWith(packageType);
  expect(mocks.check).not.toHaveBeenCalled();
  expect(mocks.selectUpdater).not.toHaveBeenCalled();
});

it("keeps a known release on retry failure and enables auto update when metadata recovers", async () => {
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  writeFileSync(join(resources, "package-type"), "nsis");
  const name = "AiraMusic.exe";
  mocks.checkReleaseUpdate
    .mockResolvedValueOnce({ version, releaseUrl, action: "release" })
    .mockRejectedValueOnce(new Error("network error"))
    .mockResolvedValueOnce({ version, releaseUrl, action: "open-installer", asset: { name } });
  mocks.check.mockResolvedValueOnce({
    isUpdateAvailable: true,
    updateInfo: { version, files: [{ url: name, sha512: "hash" }] }
  });

  const updater = new MainUpdater();
  updater.init();
  expect(mocks.pruneInstallers).toHaveBeenCalledOnce();
  await updater.check();
  expect(updater.state).toMatchObject({ status: "available", action: "release", version });
  expect(mocks.check).not.toHaveBeenCalled();

  await updater.check();
  expect(updater.state).toMatchObject({
    status: "available",
    action: "release",
    version,
    releaseUrl,
    error: "network error"
  });

  await updater.check();
  expect(updater.state).toMatchObject({ status: "available", action: "download", version });
  expect(updater.state).not.toHaveProperty("error");
  expect(mocks.check).toHaveBeenCalledOnce();
});

it.each([
  ["win32", "nsis", "", "AiraMusic.exe"],
  ["linux", "deb", "", "AiraMusic.deb"],
  ["linux", "rpm", "", "AiraMusic.rpm"]
])(
  "checks and installs %s/%s through its updater",
  async (platform, packageType, appImage, name) => {
    Object.defineProperty(process, "platform", { configurable: true, value: platform });
    vi.stubEnv("APPIMAGE", appImage);
    writeFileSync(join(resources, "package-type"), packageType);
    mocks.check.mockResolvedValue({
      isUpdateAvailable: true,
      updateInfo: { version, files: [{ url: name, sha512: "hash" }] }
    });
    mocks.checkReleaseUpdate.mockResolvedValue({
      version,
      releaseUrl,
      action: platform === "win32" ? "open-installer" : "release",
      asset: { name }
    });
    mocks.download.mockResolvedValueOnce([join(resources, name)]);

    const updater = new MainUpdater();
    updater.init();
    await Promise.all([updater.check(), updater.check()]);
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(mocks.checkReleaseUpdate).toHaveBeenCalledExactlyOnceWith(packageType);
    expect(mocks.selectUpdater).toHaveBeenCalledExactlyOnceWith(packageType);
    expect(updater.prepareInstall()).toBeUndefined();

    await updater.download();
    expect(updater.state).toMatchObject({ status: "downloaded", version, action: "install" });

    const install = updater.prepareInstall();
    expect(updater.prepareInstall()).toBeUndefined();
    install?.();
    if (platform === "win32") {
      expect(mocks.openInstaller).toHaveBeenCalledExactlyOnceWith(
        join(resources, name),
        releaseUrl,
        ["--updated", "--force-run"]
      );
      expect(mocks.install).not.toHaveBeenCalled();
    } else {
      expect(mocks.install).toHaveBeenCalledOnce();
    }
  }
);

it.each([
  ["darwin", "dmg"],
  ["win32", "msi"]
])("hands the downloaded %s/%s to the quit callback", async (platform, type) => {
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
  writeFileSync(join(resources, "package-type"), type);
  const asset = { name: `AiraMusic.${type}` };
  const file = join(resources, asset.name);
  mocks.checkReleaseUpdate.mockResolvedValue({
    version,
    releaseUrl,
    action: "open-installer",
    asset
  });
  mocks.downloadInstaller.mockResolvedValue(file);

  const updater = new MainUpdater();
  updater.init();
  await updater.check();
  expect(updater.prepareInstall()).toBeUndefined();
  await updater.download();
  expect(mocks.downloadInstaller).toHaveBeenCalledWith(asset, expect.any(Function));
  expect(updater.state).toMatchObject({
    status: "downloaded",
    version: "1.6.1",
    action: "open-installer"
  });
  const quit = updater.prepareInstall();
  expect(mocks.openInstaller).not.toHaveBeenCalled();
  quit?.();
  expect(mocks.openInstaller).toHaveBeenCalledExactlyOnceWith(file, releaseUrl);
});

it.each([
  ["win32", "nsis", "open-installer"],
  ["linux", "deb", "release"]
])(
  "preserves the detected release when the updater fails to check on %s",
  async (platform, type, action) => {
    Object.defineProperty(process, "platform", { configurable: true, value: platform });
    writeFileSync(join(resources, "package-type"), type);
    mocks.check.mockRejectedValue(new Error("net::ERR_CONNECTION_CLOSED"));
    mocks.checkReleaseUpdate.mockResolvedValue({
      version,
      releaseUrl,
      releaseNotes: "## 修复",
      action,
      asset: { name: "AiraMusic.exe" }
    });

    const updater = new MainUpdater();
    updater.init();
    await updater.check();

    expect(mocks.check).toHaveBeenCalledOnce();
    expect(updater.state).toMatchObject({
      status: "available",
      version,
      releaseUrl,
      releaseNotes: "## 修复",
      action
    });
  }
);

it.each([
  ["win32", "nsis", "open-installer", "AiraMusic.exe"],
  ["linux", "deb", "release", "AiraMusic.deb"]
])("falls back when an automatic download fails on %s", async (platform, type, action, name) => {
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
  writeFileSync(join(resources, "package-type"), type);
  const asset = { name };
  mocks.checkReleaseUpdate.mockResolvedValue({ version, releaseUrl, action, asset });
  mocks.check.mockResolvedValue({
    isUpdateAvailable: true,
    updateInfo: { version, files: [{ url: name, sha512: "hash" }] }
  });
  mocks.download.mockRejectedValue(new Error("network error"));
  mocks.downloadInstaller.mockResolvedValue(join(resources, name));

  const updater = new MainUpdater();
  updater.init();
  await updater.check();
  await updater.download();

  if (platform === "win32") {
    expect(mocks.downloadInstaller).toHaveBeenCalledExactlyOnceWith(asset, expect.any(Function));
    expect(updater.state).toMatchObject({ status: "downloaded", action, version, releaseUrl });
  } else {
    expect(mocks.downloadInstaller).not.toHaveBeenCalled();
    expect(updater.state).toMatchObject({
      status: "available",
      action,
      version,
      releaseUrl,
      error: "network error"
    });
  }
});

it("offers the release page when manual downloading also fails", async () => {
  Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
  mocks.checkReleaseUpdate.mockResolvedValue({
    version,
    releaseUrl,
    action: "open-installer",
    asset: { name: "AiraMusic.dmg" }
  });
  mocks.downloadInstaller.mockRejectedValue(new Error("HTTP 404"));
  const updater = new MainUpdater();

  await updater.check();
  await updater.download();
  expect(updater.state).toMatchObject({
    status: "available",
    action: "release",
    version,
    releaseUrl,
    error: "HTTP 404"
  });
});

it("opens the release page when the Linux updater's installation handoff throws", async () => {
  Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
  writeFileSync(join(resources, "package-type"), "deb");
  const name = "AiraMusic.deb";
  mocks.checkReleaseUpdate.mockResolvedValue({
    version,
    releaseUrl,
    action: "release",
    asset: { name }
  });
  mocks.check.mockResolvedValue({
    isUpdateAvailable: true,
    updateInfo: { version, files: [{ url: name, sha512: "hash" }] }
  });
  mocks.download.mockResolvedValue([join(resources, name)]);
  mocks.openRelease.mockResolvedValue(undefined);
  const error = new Error("install handoff failed");
  mocks.install.mockImplementation(() => {
    throw error;
  });

  const updater = new MainUpdater();
  updater.init();
  await updater.check();
  await updater.download();
  updater.prepareInstall()?.();
  expect(mocks.openInstaller).not.toHaveBeenCalled();
  expect(mocks.openRelease).toHaveBeenCalledExactlyOnceWith(releaseUrl, error);
  await vi.waitFor(() => expect(mocks.quit).toHaveBeenCalledOnce());
});

it("offers the release page without loading a manifest when an automatic installer is missing", async () => {
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  writeFileSync(join(resources, "package-type"), "nsis");
  mocks.checkReleaseUpdate.mockResolvedValue({ version: "1.6.1", action: "release" });

  const updater = new MainUpdater();
  updater.init();
  await updater.check();

  expect(mocks.check).not.toHaveBeenCalled();
  expect(updater.state).toMatchObject({ status: "available", version: "1.6.1", action: "release" });
});

it.each([
  ["win32", "nsis", "open-installer", "nsis", "AiraMusic.exe"],
  ["win32", "msi", "open-installer", "open", "AiraMusic.msi"],
  ["darwin", "dmg", "open-installer", "open", "AiraMusic.dmg"],
  ["linux", "deb", "release", "deb", "AiraMusic.deb"],
  ["linux", "rpm", "release", "rpm", "AiraMusic.rpm"]
])(
  "hands off the downloaded %s/%s when cleanup times out",
  async (platform, type, action, target, name) => {
    Object.defineProperty(process, "platform", { configurable: true, value: platform });
    writeFileSync(join(resources, "package-type"), type);
    const file = join(resources, name);
    mocks.checkReleaseUpdate.mockResolvedValue({ version, releaseUrl, action, asset: { name } });
    mocks.check.mockResolvedValue({
      isUpdateAvailable: true,
      updateInfo: { version, files: [{ url: name, sha512: "hash" }] }
    });
    mocks.download.mockResolvedValue([file]);
    mocks.downloadInstaller.mockResolvedValue(file);

    const updater = new MainUpdater();
    updater.init();
    await updater.check();
    await updater.download();
    updater.prepareInstall()?.("after-exit");

    expect(mocks.scheduleInstall).toHaveBeenCalledExactlyOnceWith({
      target,
      file,
      releaseUrl,
      runAfterInstall: target !== "open"
    });
    expect(mocks.openInstaller).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
  }
);

it("announces the release even when the automatic manifest check hangs", async () => {
  vi.useFakeTimers();
  try {
    Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
    writeFileSync(join(resources, "package-type"), "deb");
    mocks.checkReleaseUpdate.mockResolvedValue({
      version,
      releaseUrl,
      action: "release",
      asset: { name: "AiraMusic.deb" }
    });
    mocks.check.mockReturnValue(new Promise(() => {}));
    const updater = new MainUpdater();
    updater.init();
    const checking = updater.check();
    await vi.advanceTimersByTimeAsync(10_000);
    await checking;
    expect(updater.state).toMatchObject({ status: "available", action: "release", version });
  } finally {
    vi.useRealTimers();
  }
});

it("retains the failure reason and permits another check", async () => {
  mocks.checkReleaseUpdate
    .mockRejectedValueOnce(new Error("GitHub Releases HTTP 403"))
    .mockResolvedValueOnce({
      action: "current",
      version,
      releaseNotes: "当前版本日志",
      releaseUrl
    });
  const updater = new MainUpdater();
  updater.init();

  await updater.check();
  expect(updater.state).toMatchObject({ status: "error", error: "GitHub Releases HTTP 403" });
  await updater.check();
  expect(updater.state).toMatchObject({
    status: "current",
    version,
    releaseNotes: "当前版本日志",
    releaseUrl
  });
});
