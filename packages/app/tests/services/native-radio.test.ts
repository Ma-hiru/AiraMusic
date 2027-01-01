import { EventEmitter } from "node:events";

import {
  openRadio,
  closeRadio,
  relayRadio,
  handleRadio,
  connectRadio,
  disconnectRadio
} from "../../src/inner/ui-native/radio";

const mocks = vi.hoisted(() => ({
  send: vi.fn<(packet: unknown) => Promise<void>>(async () => {}),
  commit: vi.fn(),
  get: vi.fn(),
  restore: vi.fn(),
  available: true
}));
vi.mock("@/lib/handle", () => ({ MainHandle: { get: () => ({ services: { uiNative: mocks } }) } }));
vi.mock("@/lib/window-manager", () => ({
  MainWindowManager: { get: mocks.get, checkAndShow: mocks.restore }
}));
vi.mock("../../src/inner/ui-native/driver", () => ({ send: mocks.send }));
const main = Object.assign(new EventEmitter(), {
  webContents: new EventEmitter(),
  isVisible: () => true,
  isDestroyed: () => false,
  hide: vi.fn()
});
const id = () => (mocks.send.mock.calls[0]![0] as { OpenRadio: number }).OpenRadio;
const opened = (session: number) => handleRadio({ session, track_id: null, action: "Opened" });
beforeEach(() => {
  connectRadio(mocks.commit);
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.get.mockReturnValue(main);
  mocks.available = true;
});
afterEach(() => {
  disconnectRadio(false);
  vi.useRealTimers();
});
it("原生不可用时直接回退，超时也不隐藏主窗，迟到回执不会接管下一次打开", async () => {
  mocks.available = false;
  await expect(openRadio()).resolves.toBe(false);
  mocks.available = true;
  const pending = openRadio();
  const old = id();
  vi.advanceTimersByTime(2600);
  await expect(pending).resolves.toBe(false);
  expect(mocks.send).toHaveBeenCalledWith({ CloseRadio: old });
  mocks.send.mockClear();
  const next = openRadio();
  opened(old);
  expect(main.hide).not.toHaveBeenCalled();
  opened(id());
  await expect(next).resolves.toBe(true);
  expect(main.hide).toHaveBeenCalledOnce();
});
it("合并打开，切回主窗口关闭 Radio，意外退出时恢复主窗", async () => {
  const a = openRadio();
  expect(openRadio()).toBe(a);
  const session = id();
  opened(session);
  await a;
  main.emit("show");
  expect(mocks.send).toHaveBeenCalledWith({ CloseRadio: session });
  expect(mocks.restore).not.toHaveBeenCalled();
  mocks.send.mockClear();
  const b = openRadio();
  opened(id());
  await b;
  closeRadio(true, false);
  expect(mocks.restore).toHaveBeenCalledWith(main);
  expect(main.listenerCount("show")).toBe(0);
  expect(main.webContents.listenerCount("did-start-loading")).toBe(0);
});
it("丢弃折叠前的评论、过期会话和切歌前发出的定位请求", async () => {
  const a = openRadio();
  const session = id();
  opened(session);
  await a;
  handleRadio({ session, track_id: null, action: { Panel: { expanded: false, revision: 1 } } });
  mocks.commit.mockClear();
  mocks.send.mockClear();
  relayRadio({
    session,
    trackID: 1,
    data: { Comments: { items: [], revision: 0, failed: false } }
  });
  relayRadio({ session: session + 1, trackID: 1, data: { Likes: "3" } });
  handleRadio({ session, track_id: 1n, action: { Jump: 320 } }, 2);
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.commit).not.toHaveBeenCalled();
  handleRadio({ session, track_id: 2n, action: { Jump: 320 } }, 2);
  expect(mocks.commit).toHaveBeenCalledWith({ type: "jump", trackID: 2, timeMS: 320 });
});

it("重连重新发布 Radio 会话，保留主窗隐藏状态，重建超时恢复主窗", async () => {
  const ready = openRadio();
  const old = id();
  opened(old);
  expect(await ready).toBe(true);
  mocks.send.mockClear();
  connectRadio(mocks.commit);
  expect(id()).not.toBe(old);
  opened(id());
  expect(main.hide).toHaveBeenCalledOnce();
  expect(mocks.commit).toHaveBeenLastCalledWith(expect.objectContaining({ session: id() }));
  connectRadio(mocks.commit);
  vi.advanceTimersByTime(2600);
  expect(mocks.restore).toHaveBeenCalledOnce();
});
