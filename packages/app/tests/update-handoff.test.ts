import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync, mkdtempSync, writeFileSync } from "node:fs";
import {
  runUpdateAfterExit,
  updateHandoffSwitch,
  scheduleUpdateAfterExit
} from "@mahiru/app/lib/update-handoff";

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(),
  ready: vi.fn(),
  relaunch: vi.fn(),
  exit: vi.fn(),
  open: vi.fn(),
  openRelease: vi.fn(),
  deb: vi.fn(),
  rpm: vi.fn()
}));

vi.mock("electron", () => ({
  app: {
    getPath: mocks.getPath,
    whenReady: mocks.ready,
    relaunch: mocks.relaunch,
    exit: mocks.exit
  }
}));
vi.mock("@/lib/log", () => ({ UpdateLog: { info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/manual-updater", () => ({
  launchInstaller: mocks.open,
  openReleaseOnInstallError: mocks.openRelease,
  nsisInstallArgs: (runAfter: boolean) => (runAfter ? ["--updated", "--force-run"] : ["--updated"])
}));
vi.mock("electron-updater", async () => {
  const { EventEmitter } = await import("node:events");
  class DebUpdater extends EventEmitter {
    downloadedUpdateHelper?: { file: string };
    doInstall() {
      return mocks.deb(this.downloadedUpdateHelper?.file);
    }
  }
  class RpmUpdater extends EventEmitter {
    downloadedUpdateHelper?: { file: string };
    doInstall() {
      return mocks.rpm(this.downloadedUpdateHelper?.file);
    }
  }
  return { default: { DebUpdater, RpmUpdater } };
});

const releaseUrl = "https://github.com/Ma-hiru/AiraMusic/releases/tag/v1.10.0";
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const argPrefix = `--${updateHandoffSwitch}=`;
let data: string;

beforeEach(() => {
  vi.resetAllMocks();
  data = mkdtempSync(join(tmpdir(), "aira-handoff-"));
  mocks.getPath.mockReturnValue(data);
});

afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  rmSync(data, { recursive: true, force: true });
});

function scheduledId() {
  const args = mocks.relaunch.mock.calls[0]![0].args as string[];
  return args.find((arg) => arg.startsWith(argPrefix))!.slice(argPrefix.length);
}

it.each([
  ["darwin", "open", "AiraMusic.dmg", undefined],
  ["win32", "open", "AiraMusic.msi", undefined],
  ["win32", "nsis", "AiraMusic.exe", ["--updated", "--force-run"]]
] as const)(
  "opens the %s/%s installer once from the handoff",
  async (platformName, target, name, args) => {
    Object.defineProperty(process, "platform", { ...platform, value: platformName });
    const file = join(data, name);

    scheduleUpdateAfterExit({ target, file, releaseUrl, runAfterInstall: target === "nsis" });
    expect(mocks.open).not.toHaveBeenCalled();
    const id = scheduledId();
    await runUpdateAfterExit(id);
    expect(mocks.open.mock.calls).toEqual([args ? [file, args] : [file]]);
    expect(mocks.open).toHaveBeenCalledBefore(mocks.exit);
    expect(mocks.openRelease).not.toHaveBeenCalled();
    await runUpdateAfterExit(id);
    expect(mocks.open).toHaveBeenCalledOnce();
  }
);

it.each(["deb", "rpm"] as const)(
  "installs the cached %s and restarts without the handoff switch",
  async (target) => {
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    const file = join(data, `AiraMusic.${target}`);
    writeFileSync(file, "cached package");
    mocks[target].mockReturnValue(true);
    const argv = process.argv;
    try {
      process.argv = [argv[0]!, "--log-level=debug"];
      scheduleUpdateAfterExit({ target, file, releaseUrl, runAfterInstall: true });
      const id = scheduledId();
      process.argv = [argv[0]!, argPrefix + id, "--log-level=debug"];
      await runUpdateAfterExit(id);
      expect(mocks[target]).toHaveBeenCalledExactlyOnceWith(file);
      expect(mocks.relaunch).toHaveBeenLastCalledWith({ args: ["--log-level=debug"] });
      expect(mocks.exit).toHaveBeenCalledOnce();
    } finally {
      process.argv = argv;
    }
  }
);

it("opens the corresponding release when launching the installer fails after forced exit", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const error = new Error("cannot open DMG");
  mocks.open.mockRejectedValue(error);
  scheduleUpdateAfterExit({
    target: "open",
    file: join(data, "AiraMusic.dmg"),
    releaseUrl,
    runAfterInstall: false
  });
  await runUpdateAfterExit(scheduledId());
  expect(mocks.openRelease).toHaveBeenCalledExactlyOnceWith(releaseUrl, error);
  expect(mocks.openRelease).toHaveBeenCalledBefore(mocks.exit);
});
