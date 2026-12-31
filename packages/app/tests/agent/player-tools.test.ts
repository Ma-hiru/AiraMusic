import { expectTypeOf } from "vitest";
import { createAgentToolCatalog } from "@mahiru/app/inner/agent/tools";
import {
  AgentToolPlayerMode,
  AgentToolPlayerSeek,
  AgentToolTrackDetail,
  AgentToolPlayerAction,
  AgentToolPlayerVolume,
  AgentToolPlaylistEdit,
  AgentToolPlayerQueueAdd,
  AgentToolPlaylistModify,
  AgentToolPlayerQueueRemove
} from "@mahiru/app/inner/agent/tools/renderer";
import type { AgentToolRequest } from "@mahiru/ipc/types";

vi.mock("@mahiru/app/lib/web-search", () => ({ WebBrowser: {} }));

vi.mock("electron", () => ({
  app: { isReady: () => false },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  session: { fromPartition: vi.fn() },
  BrowserWindow: class {}
}));

describe("Agent 播放器工具", () => {
  it("歌单编辑区分不修改和明确清空，拒绝未知字段和无效标签", () => {
    const schema = AgentToolPlaylistEdit.inputSchema;
    expect(schema.parse({ id: 1, name: " 新名称 " })).toEqual({ id: 1, name: "新名称" });
    expect(schema.parse({ id: 1, desc: "", tags: [] })).toEqual({ id: 1, desc: "", tags: [] });
    for (const fields of [
      {},
      { name: " " },
      { name: "a".repeat(41) },
      { desc: "a".repeat(1001) },
      { tags: ["1", "2", "3", "4"] },
      { tags: ["摇滚", " 摇滚"] },
      { name: "x", tag: "摇滚" }
    ]) {
      expect(schema.safeParse({ id: 1, ...fields }).success).toBe(false);
    }
  });

  it("使用明确且有界的队列参数", () => {
    const addSchema = AgentToolPlayerQueueAdd.inputSchema;
    const removeSchema = AgentToolPlayerQueueRemove.inputSchema;

    expect(addSchema.safeParse({ ids: [1, 2], position: "next" }).success).toBe(true);
    expect(addSchema.safeParse({ ids: [], position: "next" }).success).toBe(false);
    expect(addSchema.safeParse({ ids: [1], position: "middle" }).success).toBe(false);
    expect(removeSchema.safeParse({ scope: "tracks", ids: [1, 2] }).success).toBe(true);
    expect(removeSchema.safeParse({ scope: "tracks", ids: [] }).success).toBe(false);
    expect(removeSchema.safeParse({ scope: "all", ids: null }).success).toBe(true);
    expect(removeSchema.safeParse({ scope: "all", ids: [1] }).success).toBe(false);
  });

  it("设置播放模式时至少要求一个字段", () => {
    const schema = AgentToolPlayerMode.inputSchema;

    expect(schema.safeParse({ repeat: "one" }).success).toBe(true);
    expect(schema.safeParse({ shuffle: true }).success).toBe(true);
    expect(schema.safeParse({ repeat: "all", shuffle: false }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
  });

  it("Agent 播放器动作的 IPC 类型与运行时校验一致", () => {
    const schema = AgentToolPlayerAction.inputSchema;
    type Action = Extract<
      AgentToolRequest,
      { tool: "agent-tool-player-action" }
    >["input"]["action"];
    expectTypeOf<
      Parameters<typeof AgentToolPlayerAction.execute>[0]["action"]
    >().toEqualTypeOf<Action>();

    expect(schema.safeParse({ action: "play" }).success).toBe(true);
    expect(schema.safeParse({ action: "exit" }).success).toBe(false);
    expect(schema.safeParse({ action: "update" }).success).toBe(false);
    expect(schema.safeParse({ action: "open-now-playing" }).success).toBe(false);
    expect(schema.safeParse({ action: "play-toggle" }).success).toBe(false);
  });

  it("拒绝空控制、非法进度和无界批量请求", () => {
    const volumeSchema = AgentToolPlayerVolume.inputSchema;
    const seekSchema = AgentToolPlayerSeek.inputSchema;
    const detailSchema = AgentToolTrackDetail.inputSchema;
    const playlistModifySchema = AgentToolPlaylistModify.inputSchema;

    expect(volumeSchema.safeParse({}).success).toBe(false);
    expect(volumeSchema.safeParse({ volume: 75 }).success).toBe(true);
    expect(seekSchema.safeParse({ position: "50%" }).success).toBe(true);
    expect(seekSchema.safeParse({ position: "101%" }).success).toBe(false);
    expect(seekSchema.safeParse({ position: "later" }).success).toBe(false);
    expect(detailSchema.safeParse({ ids: [], mode: "simple" }).success).toBe(false);
    expect(
      detailSchema.safeParse({ ids: Array.from({ length: 101 }, (_, index) => index + 1) }).success
    ).toBe(false);
    expect(playlistModifySchema.safeParse({ op: "add", pid: 1, trackIds: [] }).success).toBe(false);
  });

  it("仅在开启破坏性工具后暴露队列移除", () => {
    const safeCatalog = createAgentToolCatalog(false);
    const fullCatalog = createAgentToolCatalog(true);
    const safeNames = safeCatalog.list.map((tool) => tool.name);
    const fullNames = fullCatalog.list.map((tool) => tool.name);

    expect(safeNames).toContain("agent-tool-player-queue-add");
    expect(safeNames).toContain("agent-tool-player-mode");
    expect(safeNames).not.toContain("agent-tool-player-queue-remove");
    expect(fullNames).toContain("agent-tool-player-queue-remove");
    expect(fullCatalog.parallelSafeNames).not.toContain("agent-tool-player-queue-add");
    expect(fullCatalog.parallelSafeNames).not.toContain("agent-tool-player-mode");
    expect(fullCatalog.parallelSafeNames).not.toContain("agent-tool-player-queue-remove");
  });

  it("为 MCP 工具保留有界调用超时", () => {
    expect(AgentToolPlayerQueueAdd.timeoutMs).toBe(30_000);
    expect(AgentToolPlayerQueueRemove.timeoutMs).toBe(5_000);
    expect(AgentToolPlayerMode.timeoutMs).toBe(5_000);
  });
});
