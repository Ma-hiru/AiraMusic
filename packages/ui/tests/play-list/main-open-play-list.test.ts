import { openPlayerQueue, openPlayListDisplay } from "@mahiru/ui/common/lib/open-play-list-display";

vi.mock("@mahiru/ipc/renderer", () => ({ RendererIPC: { NormalChannel: { send: mocks.send } } }));
const mocks = vi.hoisted(() => ({ send: vi.fn(), ready: vi.fn(), deliver: vi.fn() }));
vi.mock("@/common/lib/window", () => ({
  RendererWindow: { display: { reactReadyAwait: mocks.ready } }
}));
vi.mock("@/common/lib/bus", () => ({
  RendererIPCMessageBus: { display: { deliver: mocks.deliver } }
}));

afterEach(() => vi.clearAllMocks());

it("waits for the display renderer before requesting its queue page and leaves the main route intact", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  mocks.ready.mockReturnValue(promise);
  const previous = window.location.pathname + window.location.search;
  window.history.replaceState(null, "", "/playlist?id=42&source=normal");
  try {
    const opening = openPlayListDisplay();
    expect(mocks.ready).toHaveBeenCalledOnce();
    expect(mocks.deliver).not.toHaveBeenCalled();
    resolve();
    await opening;
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({ type: "play-list" });
    expect(window.location.pathname + window.location.search).toBe("/playlist?id=42&source=normal");
  } finally {
    window.history.replaceState(null, "", previous);
  }
});

it("does not send a page request when display startup fails", async () => {
  mocks.ready.mockRejectedValue(new Error("display unavailable"));
  await expect(openPlayListDisplay()).rejects.toThrow("display unavailable");
  expect(mocks.deliver).not.toHaveBeenCalled();
});

it.each(["disabled", "unavailable", "disconnected", "opened"])("播放列表入口 %s", async (state) => {
  mocks.ready.mockResolvedValue(undefined);
  if (state === "disconnected") mocks.send.mockRejectedValueOnce(new Error("IPC disconnected"));
  else if (state !== "disabled") mocks.send.mockResolvedValueOnce(state === "opened");
  await openPlayerQueue(state !== "disabled");
  expect(mocks.send).toHaveBeenCalledTimes(state === "disabled" ? 0 : 1);
  if (state === "opened") {
    expect(mocks.ready).not.toHaveBeenCalled();
    expect(mocks.deliver).not.toHaveBeenCalled();
  } else {
    expect(mocks.ready).toHaveBeenCalledOnce();
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({ type: "play-list" });
  }
});
