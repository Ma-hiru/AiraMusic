import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { editAgentPlaylist } from "@mahiru/ui/wins/main/lib/edit-agent-playlist";
import { createPlaylistEditModal } from "@mahiru/ui/common/components/display/modal/playlist-edit-modal";
import type { NeteasePlaylist } from "@mahiru/ui/common/netease/models";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  loggedIn: vi.fn(),
  categories: vi.fn(),
  modified: vi.fn(),
  close: vi.fn(),
  user: { userId: 7, likedPlaylist: { id: 10 }, userPlaylists: [{ id: 42 }] }
}));
vi.mock("@mahiru/ui/common/netease/api/request", () => ({ apiRequest: mock.request }));
vi.mock("@mahiru/ui/common/netease/api", async () => ({
  NeteaseAPIPlaylist: (await import("@mahiru/ui/common/netease/api/playlist")).default
}));
vi.mock("@mahiru/ui/common/netease/services", () => ({
  NeteaseServicesPlaylist: { categories: mock.categories }
}));
vi.mock("@mahiru/ui/common/netease/models", () => ({
  NeteasePlaylistSummary: { isPrivacy: () => false }
}));
vi.mock("@mahiru/ui/common/store/user", () => ({
  userStoreSnapshot: () => ({ _user: mock.user, isLoggedIn: mock.loggedIn })
}));
vi.mock("@mahiru/ui/common/lib/bus", () => ({
  RendererIPCMessageBus: { modified: { twoWay: mock.modified } }
}));
vi.mock("@mahiru/ui/common/components/display/modal/use", () => ({
  default: { close: mock.close }
}));
vi.mock("@mahiru/ui/common/components/display/toast", () => ({ default: { show: vi.fn() } }));
vi.mock("@mahiru/ui/common/lib/format", () => ({ RendererFormat: {} }));

beforeEach(() => {
  vi.clearAllMocks();
  mock.loggedIn.mockReturnValue(true);
  mock.categories.mockResolvedValue(["摇滚", "流行"]);
  mock.request.mockResolvedValue({ code: 200, updated: ["name"], failed: [] });
});
afterEach(cleanup);
function form() {
  const playlist = {
    id: 42,
    name: "旧名",
    description: "旧简介",
    tags: ["流行"],
    coverImgUrl: "cover.png"
  } as NeteasePlaylist;
  render(createPlaylistEditModal({ playlist, onTyping: vi.fn() }).content);
}

it("编辑弹窗只提交实际改过的字段", async () => {
  form();
  fireEvent.change(screen.getByPlaceholderText("歌单名称"), { target: { value: " 新名 " } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(mock.close).toHaveBeenCalledOnce());
  expect(mock.request).toHaveBeenCalledOnce();
  expect(mock.request.mock.calls[0]![0].data).toStrictEqual({
    id: 42,
    name: "新名"
  });
});
it("弹窗直接保存不改任何字段", async () => {
  form();
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(mock.close).toHaveBeenCalledOnce());
  expect(mock.request).not.toHaveBeenCalled();
});
it("Agent 复用编辑接口，合并字段并同步侧栏和歌单", async () => {
  const signal = new AbortController().signal;
  const tags = ["摇滚", "流行"];
  mock.request.mockResolvedValueOnce({ code: 200, updated: ["desc", "tags"], failed: [] });
  await expect(editAgentPlaylist({ id: 42, desc: "", tags }, signal)).resolves.toEqual({
    id: 42,
    updated: ["desc", "tags"]
  });
  expect(tags).toEqual(["摇滚", "流行"]);
  expect(mock.request).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      url: "/playlist/update",
      method: "post",
      data: { id: 42, desc: "", tags: "摇滚;流行" },
      signal
    })
  );
  expect(mock.modified).toHaveBeenCalledWith({ type: "user-playlist" });
  expect(mock.modified).toHaveBeenCalledWith({
    type: "playlist-update",
    source: "normal",
    id: "42"
  });
});
it("明确清空标签不查询分类，部分失败时刷新并报告已生效项", async () => {
  mock.request.mockResolvedValueOnce({ code: 200, updated: ["tags"], failed: ["desc"] });
  await expect(
    editAgentPlaylist({ id: 42, desc: "简介", tags: [] }, new AbortController().signal)
  ).rejects.toThrow(/tags.*desc/);
  expect(mock.request.mock.calls[0]![0].data.tags).toBe("");
  expect(mock.categories).not.toHaveBeenCalled();
  expect(mock.modified).toHaveBeenCalledTimes(2);
});
it("未登录、无效标签和取消操作均不写入", async () => {
  const controller = new AbortController();
  mock.loggedIn.mockReturnValueOnce(false);
  await expect(editAgentPlaylist({ id: 42, name: "x" }, controller.signal)).rejects.toThrow("登录");
  await expect(editAgentPlaylist({ id: 42, tags: ["非官方"] }, controller.signal)).rejects.toThrow(
    "官方"
  );
  controller.abort();
  await expect(editAgentPlaylist({ id: 42, name: "x" }, controller.signal)).rejects.toThrow();
  expect(mock.request).not.toHaveBeenCalled();
});
it("未同步到侧栏时先验证创建者，拒绝修改他人歌单", async () => {
  mock.request.mockResolvedValueOnce({ code: 200, playlist: { id: 88, creator: { userId: 2 } } });
  await expect(
    editAgentPlaylist({ id: 88, name: "x" }, new AbortController().signal)
  ).rejects.toThrow("自己");
  expect(mock.request).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: "/playlist/detail" })
  );
});
