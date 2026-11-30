import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { EventEmitter } from "node:events";
import {
  rmSync,
  mkdirSync,
  utimesSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from "node:fs";
import {
  launchInstaller,
  checkReleaseUpdate,
  pruneManualInstallers,
  openInstallerAfterQuit,
  downloadManualInstaller
} from "@mahiru/app/lib/manual-updater";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  getVersion: vi.fn(),
  getPath: vi.fn(),
  once: vi.fn(),
  quit: vi.fn(),
  spawn: vi.fn(),
  openPath: vi.fn(),
  openExternal: vi.fn()
}));

vi.mock("electron", () => ({
  app: {
    getVersion: mocks.getVersion,
    getPath: mocks.getPath,
    once: mocks.once,
    quit: mocks.quit,
    isPackaged: true
  },
  net: { fetch: mocks.fetch },
  shell: { openPath: mocks.openPath, openExternal: mocks.openExternal },
  dialog: { showErrorBox: vi.fn() }
}));
vi.mock("@/lib/log", () => ({ UpdateLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
let userData: string;
const releaseUrl = "https://github.com/Ma-hiru/AiraMusic/releases/tag/v1.10.0";

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process, "arch", { ...arch, value: "arm64" });
  userData = mkdtempSync(join(tmpdir(), "aira-manual-update-"));
  mocks.getPath.mockReturnValue(userData);
  mocks.getVersion.mockReturnValue("1.9.0");
});

afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  Object.defineProperty(process, "arch", arch);
  vi.unstubAllEnvs();
  rmSync(userData, { recursive: true, force: true });
});

it("compares stable release versions and selects the exact DMG architecture", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const name = "AiraMusic_1.10.0_mac_arm64.dmg";
  mocks.fetch.mockResolvedValueOnce(
    Response.json({
      tag_name: "v1.10.0",
      body: "## 修复",
      assets: [
        { name: "AiraMusic_1.10.0_mac_x64.dmg", size: 2 },
        { name, size: 3 }
      ]
    })
  );
  expect(await checkReleaseUpdate("zip")).toEqual({
    action: "open-installer",
    version: "1.10.0",
    releaseNotes: "## 修复",
    releaseUrl,
    asset: {
      name,
      size: 3,
      url: `https://github.com/Ma-hiru/AiraMusic/releases/download/v1.10.0/${name}`
    }
  });

  mocks.getVersion.mockReturnValue("1.10.0");
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ tag_name: "v1.10.0", body: "当前版本日志", assets: [] })
  );
  expect(await checkReleaseUpdate("dmg")).toEqual({
    action: "current",
    version: "1.10.0",
    releaseNotes: "当前版本日志",
    releaseUrl
  });
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});

it("uses the installed version's notes when the latest published version is older", async () => {
  mocks.getVersion.mockReturnValue("1.10.1");
  mocks.fetch
    .mockResolvedValueOnce(Response.json({ tag_name: "v1.10.0", body: "旧版日志" }))
    .mockResolvedValueOnce(Response.json({ tag_name: "v1.10.1", body: "已安装版本的日志" }));
  expect(await checkReleaseUpdate("dmg")).toEqual({
    action: "current",
    version: "1.10.1",
    releaseNotes: "已安装版本的日志",
    releaseUrl: "https://github.com/Ma-hiru/AiraMusic/releases/tag/v1.10.1"
  });
  expect(mocks.fetch).toHaveBeenLastCalledWith(
    "https://api.github.com/repos/Ma-hiru/AiraMusic/releases/tags/v1.10.1",
    expect.any(Object)
  );
});

it.each([
  ["tar.gz", "tar.gz"],
  ["deb", "deb"],
  ["rpm", "rpm"],
  ["appimage", "AppImage"]
])("falls back to the release page for Linux %s", async (packageType, extension) => {
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  const name = `AiraMusic_1.10.0_linux_arm64.${extension}`;
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ tag_name: "v1.10.0", assets: [{ name, size: 12 }] })
  );
  const update = await checkReleaseUpdate(packageType);
  expect(update).toMatchObject({ version: "1.10.0", action: "release" });
  expect(update).not.toHaveProperty("command");
});

it("recognizes the NSIS installer when it can be opened manually", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  const name = "AiraMusic_1.10.0_win_arm64.exe";
  const version = "1.10.0";
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ tag_name: "v1.10.0", assets: [{ name, size: 12 }] })
  );
  expect(await checkReleaseUpdate("nsis")).toMatchObject({ version, action: "open-installer" });
});

it("offers the release page when the installed architecture has no matching package", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  mocks.fetch.mockResolvedValueOnce(
    Response.json({
      tag_name: "v1.10.0",
      assets: [{ name: "AiraMusic_1.10.0_win_x64.msi", size: 12 }]
    })
  );
  expect(await checkReleaseUpdate("msi")).toMatchObject({ version: "1.10.0", action: "release" });
});

it("preserves the release when its asset data is unusable", async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ tag_name: "v1.10.0", assets: null }));
  expect(await checkReleaseUpdate("nsis")).toMatchObject({
    version: "1.10.0",
    action: "release",
    releaseUrl
  });
});

it("detects the new version from GitHub's public release page when the API is rate limited", async () => {
  mocks.fetch
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce({ ok: true, url: releaseUrl });
  expect(await checkReleaseUpdate("nsis")).toMatchObject({
    version: "1.10.0",
    action: "release",
    releaseUrl
  });
  expect(mocks.fetch).toHaveBeenLastCalledWith(
    "https://github.com/Ma-hiru/AiraMusic/releases/latest",
    expect.objectContaining({ method: "HEAD" })
  );
});

it("caches a verified DMG and discards a failed download", async () => {
  const contents = "dmg contents";
  const asset = {
    name: "AiraMusic.dmg",
    url: "https://example.test/AiraMusic.dmg",
    size: contents.length,
    digest: `sha256:${createHash("sha256").update(contents).digest("hex")}`
  };
  const progress = vi.fn();
  mocks.fetch.mockResolvedValueOnce(new Response(contents));
  const file = await downloadManualInstaller(asset, progress);
  const cache = join(userData, "update-installers");
  expect(mocks.getPath).toHaveBeenCalledExactlyOnceWith("userData");
  expect(dirname(dirname(file))).toBe(cache);
  expect(readFileSync(file, "utf8")).toBe(contents);
  expect(progress).toHaveBeenLastCalledWith(100);

  mocks.fetch.mockResolvedValueOnce(new Response("bad contents"));
  await expect(downloadManualInstaller(asset, progress)).rejects.toThrow("安装包大小或 SHA-256");
  expect(readdirSync(cache)).toHaveLength(1);
});

it("removes only expired installer directories and extends retention when opening an installer", async () => {
  const cache = join(userData, "update-installers");
  const expired = "AiraMusic-update-abcdef";
  const reopened = "AiraMusic-update-ghijkl";
  const other = "other-files";
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  for (const name of [expired, reopened, other]) {
    const directory = join(cache, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "AiraMusic.dmg"), "installer");
    utimesSync(directory, old, old);
  }

  const file = join(cache, reopened, "AiraMusic.dmg");
  mocks.openPath.mockResolvedValueOnce("");
  await launchInstaller(file);
  await pruneManualInstallers();

  expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(file);
  expect(readdirSync(cache).sort()).toEqual([reopened, other]);
  expect(readFileSync(file, "utf8")).toBe("installer");
});

it.each(["/Downloads/Test Update/AiraMusic.dmg", "C:\\Downloads\\Test Update\\AiraMusic.msi"])(
  "opens %s through the system after closing the windows",
  async (file) => {
    mocks.openPath.mockResolvedValueOnce("");
    openInstallerAfterQuit(file, releaseUrl);
    expect(mocks.quit).toHaveBeenCalledOnce();
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.once).toHaveBeenCalledExactlyOnceWith("will-quit", expect.any(Function));

    const preventDefault = vi.fn();
    mocks.once.mock.calls[0]![1]({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(mocks.quit).toHaveBeenCalledTimes(2));
    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(file);
    expect(mocks.openExternal).not.toHaveBeenCalled();
  }
);

it("opens the release page when the OS cannot open the installer", async () => {
  mocks.openPath.mockResolvedValueOnce("File association unavailable");
  openInstallerAfterQuit("/Downloads/AiraMusic.dmg", releaseUrl);
  mocks.once.mock.calls[0]![1]({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(mocks.quit).toHaveBeenCalledTimes(2));
  expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(releaseUrl);
});

it("opens the release page if the verified NSIS cache file disappeared", async () => {
  const file = join(userData, "AiraMusic.exe");
  openInstallerAfterQuit(file, releaseUrl, ["--updated", "--force-run"]);
  mocks.once.mock.calls[0]![1]({ preventDefault: vi.fn() });

  await vi.waitFor(() => expect(mocks.quit).toHaveBeenCalledTimes(2));
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.openPath).not.toHaveBeenCalled();
  expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(releaseUrl);
});

it("waits for the NSIS launcher and checks the system fallback error before quitting", async () => {
  const file = join(userData, "AiraMusic.exe");
  const args = ["--updated", "--force-run"];
  writeFileSync(file, "installer");
  const installer = new EventEmitter();
  mocks.spawn.mockReturnValueOnce(installer);
  mocks.openPath.mockResolvedValueOnce("File association unavailable");

  openInstallerAfterQuit(file, releaseUrl, args);
  mocks.once.mock.calls[0]![1]({ preventDefault: vi.fn() });
  await vi.waitFor(() =>
    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(file, args, {
      detached: true,
      stdio: "ignore"
    })
  );
  expect(mocks.quit).toHaveBeenCalledOnce();
  installer.emit("error", new Error("failed to spawn"));
  await vi.waitFor(() => expect(mocks.quit).toHaveBeenCalledTimes(2));
  expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(file);
  expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(releaseUrl);
  expect(mocks.openExternal.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.quit.mock.invocationCallOrder[1]!
  );
});
