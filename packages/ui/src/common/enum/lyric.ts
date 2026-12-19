export enum LyricMode {
  Classic = "classic",
  Flow = "flow",
  Ribbon = "ribbon",
  Vertical = "vertical"
}

export const lyricModeOptions = [
  [LyricMode.Classic, "经典"],
  [LyricMode.Flow, "接唱"],
  [LyricMode.Ribbon, "横卷"],
  [LyricMode.Vertical, "竖读"]
] as const;

export type TypographicMode = LyricMode.Ribbon | LyricMode.Vertical;

export function isTypographicMode(mode: LyricMode): mode is TypographicMode {
  return mode === LyricMode.Ribbon || mode === LyricMode.Vertical;
}
