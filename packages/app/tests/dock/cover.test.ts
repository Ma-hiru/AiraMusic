import type { NativeImage } from "electron";
import type { MessageData } from "@mahiru/ipc/types";

type TrackMeta = MessageData<"bus_deliver_track_meta">;

const mocks = vi.hoisted(() => ({
  loadCover: vi.fn<(url: string) => Promise<Nullable<NativeImage>>>(),
  setIcon: vi.fn(),
  createFromPath: vi.fn(),
  createFromBitmap: vi.fn(),
  unlisten: vi.fn(),
  icon: { isEmpty: () => false },
  empty: { isEmpty: () => true },
  app: { isPackaged: true },
  listener: undefined as Undefinable<(data: TrackMeta) => void>
}));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return mocks.app.isPackaged;
    },
    dock: { setIcon: mocks.setIcon }
  },
  nativeImage: {
    createEmpty: () => mocks.empty,
    createFromPath: mocks.createFromPath,
    createFromBitmap: mocks.createFromBitmap
  }
}));
vi.mock("@mahiru/app/lib/log", () => ({ Log: { warn: vi.fn() } }));
vi.mock("@mahiru/app/lib/path-resolver", () => ({
  MainPathResolver: { macDockIconPath: "logo-macos.png" }
}));
vi.mock("@mahiru/app/lib/now-playing-cover", () => ({ loadNowPlayingCover: mocks.loadCover }));
vi.mock("@mahiru/ipc/main", () => ({
  MainIPC: {
    MessageChannel: {
      listen: (_type: string, listener: (data: TrackMeta) => void) => {
        mocks.listener = listener;
        return mocks.unlisten;
      }
    }
  }
}));

let DockCover: typeof import("@mahiru/app/lib/dock-cover").MainDockCover;
const realPlatform = process.platform;

function fakeImage(): NativeImage {
  const image = {
    getSize: () => ({ width: 256, height: 256 }),
    crop: () => image,
    resize: () => image,
    toBitmap: () => Buffer.alloc(256 * 256 * 4, 255)
  };
  return image as unknown as NativeImage;
}

function deliver(status: TrackMeta["status"], picUrl?: string) {
  mocks.listener!({ status, track: { detail: { al: { picUrl } } } } as TrackMeta);
}

beforeAll(() => {
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
});

afterAll(() => {
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
});

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.app.isPackaged = true;
  mocks.loadCover.mockResolvedValue(fakeImage());
  mocks.createFromPath.mockImplementation(fakeImage);
  mocks.createFromBitmap.mockReturnValue(mocks.icon);
  DockCover = (await import("@mahiru/app/lib/dock-cover")).MainDockCover;
  DockCover.register();
  DockCover.setEnabled(true);
});

afterEach(() => {
  DockCover.dispose();
});

it("keeps the same album icon and restores the app icon on pause or missing cover", async () => {
  deliver("playing", "album-a");
  deliver("playing", "album-a");
  await Promise.resolve();
  expect(mocks.loadCover).toHaveBeenCalledExactlyOnceWith("album-a");
  expect(mocks.createFromPath).toHaveBeenCalledExactlyOnceWith("logo-macos.png");
  expect(mocks.setIcon).toHaveBeenCalledExactlyOnceWith(mocks.icon);

  deliver("paused", "album-a");
  expect(mocks.setIcon).toHaveBeenLastCalledWith(mocks.empty);
  deliver("playing", "album-a");
  await Promise.resolve();
  expect(mocks.setIcon).toHaveBeenLastCalledWith(mocks.icon);
  deliver("playing");
  expect(mocks.setIcon).toHaveBeenLastCalledWith(mocks.empty);
});

it("ignores a slow cover after switching albums", async () => {
  const slow = Promise.withResolvers<NativeImage>();
  mocks.loadCover.mockReturnValueOnce(slow.promise);

  deliver("playing", "album-a");
  deliver("playing", "album-b");
  await Promise.resolve();
  expect(mocks.setIcon).toHaveBeenCalledExactlyOnceWith(mocks.icon);

  slow.resolve(fakeImage());
  await Promise.resolve();
  expect(mocks.setIcon).toHaveBeenCalledTimes(1);
});

it("retries a failed cover when the same URL arrives in a later update", async () => {
  mocks.loadCover.mockResolvedValueOnce(null);
  deliver("playing", "album-a");
  await Promise.resolve();
  expect(mocks.setIcon).not.toHaveBeenCalled();

  deliver("playing", "album-a");
  await Promise.resolve();
  expect(mocks.loadCover.mock.calls).toEqual([["album-a"], ["album-a"]]);
  expect(mocks.setIcon).toHaveBeenCalledExactlyOnceWith(mocks.icon);
});

it("keeps the current request when a previous album's download fails", async () => {
  const previous = Promise.withResolvers<Nullable<NativeImage>>();
  const current = Promise.withResolvers<NativeImage>();
  mocks.loadCover.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
  deliver("playing", "album-a");
  deliver("playing", "album-b");

  previous.resolve(null);
  await Promise.resolve();
  deliver("playing", "album-b");
  expect(mocks.loadCover.mock.calls).toEqual([["album-a"], ["album-b"]]);

  current.resolve(fakeImage());
  await Promise.resolve();
  expect(mocks.setIcon).toHaveBeenCalledExactlyOnceWith(mocks.icon);
});

it("drops a pending cover when disabled and reapplies the current track when enabled", async () => {
  const slow = Promise.withResolvers<NativeImage>();
  mocks.loadCover.mockReturnValueOnce(slow.promise);

  deliver("playing", "album-a");
  DockCover.setEnabled(false);
  slow.resolve(fakeImage());
  await Promise.resolve();
  expect(mocks.setIcon).not.toHaveBeenCalled();

  DockCover.setEnabled(true);
  await Promise.resolve();
  expect(mocks.setIcon).toHaveBeenCalledExactlyOnceWith(mocks.icon);

  DockCover.dispose();
  expect(mocks.unlisten).toHaveBeenCalledOnce();
  expect(mocks.setIcon).toHaveBeenLastCalledWith(mocks.empty);
});

it("uses the macOS icon before and after covering the Electron development icon", async () => {
  DockCover.dispose();
  mocks.app.isPackaged = false;
  DockCover.register();
  expect(mocks.setIcon).toHaveBeenCalledExactlyOnceWith("logo-macos.png");

  deliver("playing", "album-a");
  await Promise.resolve();
  expect(mocks.setIcon).toHaveBeenLastCalledWith(mocks.icon);

  deliver("paused", "album-a");
  expect(mocks.setIcon).toHaveBeenLastCalledWith("logo-macos.png");
});
