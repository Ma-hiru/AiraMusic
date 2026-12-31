import { createRequire } from "node:module";
import type { ModuleDefinition } from "@neteasecloudmusicapienhanced/api/server.js";

const createOption = createRequire(import.meta.url)(
  "@neteasecloudmusicapienhanced/api/util/option"
);
const paths = {
  name: "/api/playlist/update/name",
  desc: "/api/playlist/desc/update",
  tags: "/api/playlist/tags/update"
} as const;

// 上游 playlist_update 会补齐省略的字段，还会把原始文本直接拼进 JSON。
// 只允许这三个子请求，避免为了部分编辑而向渲染进程开放任意 /batch。
export const updatePlaylist: ModuleDefinition["module"] = async (query, request) => {
  const id = Number(query.id);
  const fields = (Object.keys(paths) as (keyof typeof paths)[]).filter(
    (key) => query[key] !== undefined
  );
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    !fields.length ||
    fields.some((key) => typeof query[key] !== "string") ||
    (query.name !== undefined && !query.name.trim())
  ) {
    return { status: 400, body: { code: 400, message: "歌单资料参数无效" } };
  }
  const data = Object.fromEntries(
    fields.map((key) => [paths[key], JSON.stringify({ id, [key]: query[key] })])
  );
  const response = await request("/api/batch", data, createOption(query));
  if (response.body?.code !== 200) return response;

  // batch 外层成功只表示请求已受理。单项失败或缺失时，调用方需要知道哪些已生效。
  const updated = fields.filter((key) => response.body[paths[key]]?.code === 200);
  const failed = fields.filter((key) => !updated.includes(key));
  return { ...response, body: { code: 200, updated, failed } };
};
