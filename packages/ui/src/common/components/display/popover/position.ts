export interface PopoverPosition {
  matchWidth?: boolean;
  placement?: "top" | "bottom";
  align?: "end" | "start" | "center";
}

const gutter = 8;
const gap = 6;

/** 浮层在浏览器顶层使用视口坐标。优先按指定方向展开，放不下时选更宽裕的一侧。 */
export function positionPopover(
  trigger: HTMLElement,
  panel: HTMLElement,
  { matchWidth, align = "start", placement = "bottom" }: PopoverPosition
) {
  const rect = trigger.getBoundingClientRect();
  const maxWidth = Math.max(0, window.innerWidth - 2 * gutter);
  panel.style.maxWidth = maxWidth + "px";
  panel.style.width = matchWidth ? rect.width + "px" : "";
  // 上次定位可能限制了高度。用滚动内容高度判断能否翻回首选方向，避免在窗口边缘来回切换。
  const naturalHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
  const above = rect.top - gap - gutter;
  const below = window.innerHeight - rect.bottom - gap - gutter;
  const top =
    placement === "top"
      ? above >= naturalHeight || above >= below
      : below < naturalHeight && above > below;
  panel.style.maxHeight = Math.max(0, top ? above : below) + "px";
  const width = panel.offsetWidth;
  const start =
    align === "end"
      ? rect.right - width
      : align === "center"
        ? rect.left + (rect.width - width) / 2
        : rect.left;
  const left = Math.max(gutter, Math.min(start, window.innerWidth - gutter - width));
  panel.style.left = left + "px";
  panel.style.top = (top ? rect.top - gap - panel.offsetHeight : rect.bottom + gap) + "px";
  panel.style.transformOrigin =
    rect.left + rect.width / 2 - left + "px " + (top ? "bottom" : "top");
}
