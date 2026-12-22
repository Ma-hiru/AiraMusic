import { act, renderHook } from "@testing-library/react";
import { useHeart } from "@mahiru/ui/common/hooks/use-heart";
import { useNativeBridge } from "@mahiru/ui/wins/main/hooks/use-native-bridge";

const { send, star } = vi.hoisted(() => ({ send: vi.fn(async () => ""), star: vi.fn() }));
vi.mock("@mahiru/ipc/renderer", () => ({ RendererIPC: { NormalChannel: { send } } }));
vi.mock("@/common/store/settings", () => ({
  useSettings: () => ({ shortcuts: {}, preference: { nativeNotifications: true } })
}));
vi.mock("@/common/components/display/toast", () => ({ default: { show: vi.fn() } }));
vi.mock("@/common/netease/api", () => ({ NeteaseAPITrack: { star } }));
beforeEach(() => vi.clearAllMocks());

it("挂载时注册系统键，只有实际音量变化时推送 OSD，卸载后不再发送", () => {
  const audio = new Audio();
  const hook = renderHook(() => useNativeBridge(audio));
  expect(send).toHaveBeenCalledWith("invoke_spotlight_shortcut", {
    key: "J",
    modifiers: ["ctrl", "shift"]
  });
  const change = () => audio.dispatchEvent(new Event("volumechange"));
  change();
  expect(send).toHaveBeenCalledWith("event_native_notifications", true);
  expect(send).toHaveBeenCalledWith("event_native_spotlight", true);
  expect(send).toHaveBeenCalledTimes(3);
  audio.volume = 0.5;
  change();
  change();
  expect(send).toHaveBeenLastCalledWith(
    "event_native_osd",
    expect.objectContaining({ level: 0.5, icon: "Volume" })
  );
  audio.muted = true;
  change();
  expect(send).toHaveBeenLastCalledWith(
    "event_native_osd",
    expect.objectContaining({ level: 0, icon: "Muted" })
  );
  hook.unmount();
  audio.muted = false;
  change();
  expect(send).toHaveBeenCalledTimes(5);
});

it.each([200, 500])("红心请求完成后才反馈实际结果 %s", async (code) => {
  const manager = { TrackLikedSource: { ids: {}, checkPoint: 0 }, onLikedSynced: vi.fn() };
  const hook = renderHook(() => useHeart(manager));
  const request = Promise.withResolvers<{ code: number }>();
  star.mockReturnValueOnce(request.promise);
  act(() => {
    hook.result.current.likedChange({ id: 99 } as NeteaseTrackModel);
  });
  expect(send).not.toHaveBeenCalled();
  request.resolve({ code });
  await vi.waitFor(() => expect(manager.onLikedSynced).toHaveBeenCalledOnce());
  expect(send).toHaveBeenCalledWith(
    "event_native_osd",
    code === 200 ? { text: "已添加到我喜欢", icon: "Heart" } : { text: "喜欢状态更新失败" }
  );
  hook.unmount();
});
