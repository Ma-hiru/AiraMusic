import type { MessageData } from "@mahiru/ipc/types";

const rgb = (value?: string) =>
  value && /^#[0-9a-f]{6}$/i.test(value) ? Number.parseInt(value.slice(1), 16) : undefined;

// 复用 renderer 已算好的 Monet 色阶。主进程仅做协议转换，不重新取色，也不把
// backgroundCover、原图或其他窗口数据送给辅助进程。
export function nativeTheme({ palette, mainColor }: MessageData<"bus_deliver_theme">["theme"]) {
  const main_color = rgb(mainColor) ?? 0xff5358;
  const result: Record<string, Record<string, number>> = {};
  for (const key of [
    "primary",
    "secondary",
    "tertiary",
    "neutral",
    "neutralVariant",
    "error",
    "accent"
  ]) {
    const colors: Record<string, number> = {};
    for (const [role, value] of Object.entries(palette?.[key] ?? {})) {
      if (!/^(?:[0-9]{1,2}|100|fill|ink|hover|active)$/.test(role)) continue;
      const color = rgb(value);
      if (color !== undefined) colors[role] = color;
    }
    if (Object.keys(colors).length) result[key] = colors;
  }
  return { main_color, palette: result };
}
