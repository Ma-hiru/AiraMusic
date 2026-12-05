import type { MessageData } from "@mahiru/ipc/types";
import type { IslandActionHandler } from "@mahiru/native";

type Meta = MessageData<"bus_deliver_track_meta">;
type Progress = MessageData<"bus_deliver_track_progress">;

const mocks = vi.hoisted(() => ({
  listeners: new Map<string, (value: unknown) => void>(),
  checkAndShow: vi.fn(),
  commit: vi.fn(),
  loadCover: vi.fn(),
  native: {
    createDynamicIsland: vi.fn<(handler: IslandActionHandler) => void>(),
    destroyDynamicIsland: vi.fn(),
    setDynamicIslandTrack: vi.fn(),
    setDynamicIslandPreferBuiltIn: vi.fn(),
    setDynamicIslandTrackNotification: vi.fn(),
    setDynamicIslandChorus: vi.fn(),
    setDynamicIslandProgress: vi.fn(),
    setDynamicIslandArtwork: vi.fn()
  }
}));

vi.mock("@mahiru/app/lib/log", () => ({ Log: { warn: vi.fn(), debug: vi.fn() } }));
vi.mock("@mahiru/app/lib/native-addon", () => ({ MainNativeAddon: { darwin: mocks.native } }));
vi.mock("@mahiru/app/lib/now-playing-cover", () => ({ loadNowPlayingCover: mocks.loadCover }));
vi.mock("@mahiru/app/lib/window-manager", () => ({
  MainWindowManager: { checkAndShow: mocks.checkAndShow }
}));
vi.mock("@mahiru/ipc/main", () => ({
  MainIPC: {
    MessageChannel: {
      commit: mocks.commit,
      listen: (event: string, callback: (value: unknown) => void) => {
        mocks.listeners.set(event, callback);
        return () => mocks.listeners.delete(event);
      }
    }
  }
}));

const realPlatform = process.platform;
const defaultConfig = { enabled: true, preferBuiltIn: true, trackNotification: true };
let Island: typeof import("@mahiru/app/lib/dynamic-island").MainDynamicIsland;

function deliverMeta(trackId: number, cover?: string) {
  const meta = {
    track: { id: trackId, name: "Track", detail: { al: { picUrl: cover } } },
    status: "playing",
    mode: "normal"
  } as Meta;
  mocks.listeners.get("bus_deliver_track_meta")!(meta);
}

function deliverProgress(trackID: number, currentTime: number) {
  const progress: Progress = { trackID, currentTime, duration: 200, buffered: 0, volume: 1 };
  mocks.listeners.get("bus_deliver_track_progress")!(progress);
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
  mocks.listeners.clear();
  Island = (await import("@mahiru/app/lib/dynamic-island")).MainDynamicIsland;
  Island.register();
});

afterEach(() => Island.dispose());

it("starts from the last matching playback snapshot and ignores a previous track's progress", () => {
  deliverProgress(42, 12);
  deliverMeta(42);
  expect(mocks.native.createDynamicIsland).not.toHaveBeenCalled();

  Island.configure(defaultConfig);
  expect(mocks.native.setDynamicIslandTrack).toHaveBeenCalledWith(
    expect.objectContaining({ trackId: 42, playing: true })
  );
  expect(mocks.native.setDynamicIslandProgress).toHaveBeenCalledExactlyOnceWith(42, 12, 200, 0);
  deliverMeta(43);
  deliverProgress(42, 15);
  expect(mocks.native.setDynamicIslandProgress).toHaveBeenCalledTimes(1);
  deliverProgress(43, 1);
  expect(mocks.native.setDynamicIslandProgress).toHaveBeenLastCalledWith(43, 1, 200, 0);
});

it("retries the same track snapshot after native synchronization fails", () => {
  Island.configure(defaultConfig);
  deliverMeta(42);
  mocks.native.setDynamicIslandTrack.mockImplementationOnce(() => {
    throw new Error("could not update native panel");
  });

  deliverMeta(43, "album-b");
  deliverProgress(43, 2);
  expect(mocks.native.setDynamicIslandProgress).not.toHaveBeenCalled();
  expect(mocks.loadCover).not.toHaveBeenCalled();

  deliverMeta(43, "album-b");
  expect(mocks.native.setDynamicIslandTrack).toHaveBeenCalledTimes(3);
  expect(mocks.native.setDynamicIslandProgress).toHaveBeenCalledExactlyOnceWith(43, 2, 200, 0);
  expect(mocks.loadCover).toHaveBeenCalledExactlyOnceWith("album-b");
});

it("drops late artwork after a track switch and when re-creating the panel", async () => {
  const oldCover = Promise.withResolvers<{ toPNG: () => Buffer }>();
  const png = Buffer.from([9]);
  mocks.loadCover.mockReturnValueOnce(oldCover.promise).mockResolvedValue({ toPNG: () => png });
  Island.configure(defaultConfig);
  deliverMeta(42, "old");
  deliverMeta(43, "new");
  await Promise.resolve();
  expect(mocks.native.setDynamicIslandArtwork).toHaveBeenCalledExactlyOnceWith(43, png);

  Island.configure({ ...defaultConfig, enabled: false });
  Island.configure(defaultConfig);
  oldCover.resolve({ toPNG: () => Buffer.from([1]) });
  await Promise.resolve();
  expect(mocks.native.destroyDynamicIsland).toHaveBeenCalledOnce();
  expect(mocks.native.setDynamicIslandArtwork.mock.calls).toEqual([
    [43, png],
    [43, png]
  ]);
});

it("dispatches native controls with the current track and rejects a retired panel's actions", () => {
  Island.configure(defaultConfig);
  deliverMeta(42);
  const first = mocks.native.createDynamicIsland.mock.calls[0]![0];
  first(null, { kind: "seek", trackId: 42, percent: 37 });
  expect(mocks.commit).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: { type: "seek", trackID: 42, percent: 37 } })
  );

  Island.configure({ ...defaultConfig, enabled: false });
  Island.configure(defaultConfig);
  first(null, { kind: "next", trackId: 42 });
  expect(mocks.commit).toHaveBeenCalledTimes(1);

  mocks.checkAndShow.mockReturnValue(true);
  const second = mocks.native.createDynamicIsland.mock.calls[1]![0];
  second(null, { kind: "open", trackId: 42 });
  expect(mocks.checkAndShow).toHaveBeenCalledExactlyOnceWith("main");
  expect(mocks.commit).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: "open-now-playing" })
  );
});

it("updates the display preference in place and rejects a previous track's chorus", () => {
  Island.configure(defaultConfig);
  deliverMeta(42);
  Island.configure({ ...defaultConfig, preferBuiltIn: false });
  expect(mocks.native.createDynamicIsland).toHaveBeenCalledOnce();
  expect(mocks.native.setDynamicIslandPreferBuiltIn.mock.calls).toEqual([[true], [false]]);
  Island.setChorus(42, [10, 50, Number.NaN]);
  deliverMeta(43);
  Island.setChorus(42, [12]);
  expect(mocks.native.setDynamicIslandChorus).toHaveBeenCalledExactlyOnceWith(42, [10, 50]);
});

it("counts only valid chorus points toward the native limit", () => {
  Island.configure(defaultConfig);
  deliverMeta(42);
  const validPoints = Array.from({ length: 64 }, (_, index) => index + 1);
  Island.setChorus(42, [Number.NaN, -1, ...validPoints, 100]);
  expect(mocks.native.setDynamicIslandChorus).toHaveBeenCalledExactlyOnceWith(42, validPoints);
});

it("applies the track notification preference in place and restores it when recreating the panel", () => {
  Island.configure(defaultConfig);
  deliverMeta(42);

  const disabled = { ...defaultConfig, trackNotification: false };
  Island.configure(disabled);
  Island.configure(disabled);
  expect(mocks.native.createDynamicIsland).toHaveBeenCalledOnce();
  expect(mocks.native.setDynamicIslandTrackNotification.mock.calls).toEqual([[true], [false]]);

  Island.configure({ ...disabled, enabled: false });
  Island.configure(disabled);
  expect(mocks.native.createDynamicIsland).toHaveBeenCalledTimes(2);
  expect(mocks.native.setDynamicIslandTrackNotification).toHaveBeenLastCalledWith(false);
  expect(mocks.native.setDynamicIslandTrack).toHaveBeenLastCalledWith(
    expect.objectContaining({ trackId: 42 })
  );
});

it("forwards track actions with their context and reuses the shuffle command", () => {
  Island.configure(defaultConfig);
  deliverMeta(42);
  const action = mocks.native.createDynamicIsland.mock.calls[0]![0];
  action(null, { kind: "artist", trackId: 42 });
  action(null, { kind: "artist", trackId: 42, artistId: -1 });
  expect(mocks.commit).not.toHaveBeenCalled();
  action(null, { kind: "artist", trackId: 42, artistId: 501 });
  expect(mocks.commit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: { type: "island-track", kind: "artist", artistID: 501, trackID: 42 }
    })
  );
  action(null, { kind: "shuffle-toggle", trackId: 42 });
  expect(mocks.commit).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: "shuffle-toggle" })
  );
});
