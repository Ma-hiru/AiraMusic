import { type ShortcutBindingMap, RendererShortcutConstants } from "@/common/constants/shortcut";

export function nativeBindings(shortcuts: ShortcutBindingMap) {
  const defaults = RendererShortcutConstants.defaultBindings;
  return RendererShortcutConstants.actions.map((action) => {
    const binding = shortcuts[action] ?? defaults[action];
    const mods = binding.modifiers ?? [];
    return {
      key: binding.key,
      ctrl: mods.includes("ctrl"),
      shift: mods.includes("shift"),
      alt: mods.includes("alt"),
      meta: mods.includes("meta")
    };
  });
}
