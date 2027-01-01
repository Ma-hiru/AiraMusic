import { updatePlaylist } from "../../src/services/ncm/playlist-update";

it("只改名称时不提交简介和标签，保留引号、反斜杠和换行", async () => {
  const name = '歌单 "A"\\B\nC';
  const path = "/api/playlist/update/name";
  const request = vi.fn(async () => ({ status: 200, body: { code: 200, [path]: { code: 200 } } }));
  const result = await updatePlaylist({ id: "42", name, "/api/other": "bad" }, request);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "/api/batch",
    { [path]: JSON.stringify({ id: 42, name }) },
    expect.any(Object)
  );
  expect(result.body).toEqual({ code: 200, updated: ["name"], failed: [] });
});

it("明确清空、部分失败及缺失结果按实际子请求报告", async () => {
  const desc = "/api/playlist/desc/update";
  const tags = "/api/playlist/tags/update";
  const request = vi.fn(async () => ({
    status: 200,
    body: { code: 200, [desc]: { code: 200 }, [tags]: { code: 405 } }
  }));
  const result = await updatePlaylist({ id: 42, name: "a", desc: "", tags: "" }, request);
  expect(request).toHaveBeenCalledWith(
    "/api/batch",
    expect.objectContaining({
      [desc]: JSON.stringify({ id: 42, desc: "" }),
      [tags]: JSON.stringify({ id: 42, tags: "" })
    }),
    expect.any(Object)
  );
  expect(result.body).toEqual({ code: 200, updated: ["desc"], failed: ["name", "tags"] });
});

it("空操作不会发出批量请求", async () => {
  const request = vi.fn();
  expect((await updatePlaylist({ id: 42 }, request)).status).toBe(400);
  expect(request).not.toHaveBeenCalled();
});
