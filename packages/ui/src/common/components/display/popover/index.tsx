import { cx } from "@emotion/css";
import { Check, type LucideIcon } from "lucide-react";
import {
  useId,
  useRef,
  useState,
  type ReactNode,
  useLayoutEffect,
  type KeyboardEvent
} from "react";

import { positionPopover, type PopoverPosition } from "./position";

export interface PopoverItem {
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  /** 设置 checked 表示同一组单选项，普通操作无需传入。 */
  checked?: boolean;
  onSelect: () => void;
}

interface MenuProps {
  content?: never;
  items: readonly PopoverItem[];
}

interface ContentProps {
  items?: never;
  content: ReactNode | ((close: () => void) => ReactNode);
}

export type PopoverProps = PopoverPosition &
  (MenuProps | ContentProps) & {
    label: string;
    title?: string;
    className?: string;
    disabled?: boolean;
    children: ReactNode;
    panelClassName?: string;
  };

function MenuItems({ close, items }: MenuProps & { close: () => void }) {
  return items.map(({ onSelect, label, checked, disabled, icon: Icon }) => (
    <button
      key={label}
      className={cx(
        `
          flex min-h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5
          text-left text-xs font-semibold outline-none transition-colors
          focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/60
          disabled:cursor-not-allowed disabled:opacity-40
        `,
        checked
          ? "bg-primary-soft text-ink"
          : "text-ink/85 enabled:hover:bg-ink/10 focus-visible:bg-ink/10"
      )}
      tabIndex={-1}
      type="button"
      disabled={disabled}
      aria-checked={checked}
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      onClick={() => {
        close();
        onSelect();
      }}>
      {Icon && <Icon className={cx("size-3.5 shrink-0", !checked && "opacity-75")} aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {checked && <Check className="size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />}
    </button>
  ));
}

function enabledItems(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:enabled'));
}

/** children 是按钮内容。简单菜单传 items，自定义内容可用 content(close) 主动收起。 */
export default function Popover({
  className,
  align,
  items,
  label,
  title,
  content,
  children,
  disabled,
  placement,
  matchWidth,
  panelClassName
}: PopoverProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const lastOnOpen = useRef(false);
  const role = items ? "menu" : "dialog";

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const button = trigger.current;
    const popup = panel.current;
    if (!open || !button || !popup) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    // 使用 Electron 的顶层浮层，避开播放器动画、设置滚动栏的裁剪，同时保留当前
    // 窗口的 Monet 变量和原生 Tab 顺序。显示状态由本组件管理，外部点击不抢回焦点。
    if (typeof popup.showPopover === "function" && !popup.matches(":popover-open")) {
      popup.popover = "manual";
      popup.showPopover();
    }
    const place = () => positionPopover(button, popup, { placement, align, matchWidth });
    place();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : undefined;
    observer?.observe(button);
    observer?.observe(popup);
    const dismiss = () => setOpen(false);
    // 设置侧栏可以独立滚动。按钮完全移出可见区域后，不在顶层留下失去锚点的菜单。
    const visibility =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            if (entries.some((entry) => !entry.isIntersecting)) dismiss();
          })
        : undefined;
    visibility?.observe(button);
    const outside = (e: Event) => {
      if (e.target instanceof Node && !button.contains(e.target) && !popup.contains(e.target))
        dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      visibility?.disconnect();
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, disabled, placement, align, matchWidth]);

  useLayoutEffect(() => {
    const popup = panel.current;
    if (!open || disabled || !popup) return;
    const buttons = enabledItems(popup);
    const first =
      role === "menu"
        ? lastOnOpen.current
          ? buttons.at(-1)
          : (buttons.find((el) => el.getAttribute("aria-checked") === "true") ?? buttons[0])
        : popup.querySelector<HTMLElement>(
            'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]'
          );
    (first ?? popup).focus({ preventScroll: true });
  }, [open, disabled, role]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // 由按钮自身处理 Enter / 空格，避免触发播放器的同名快捷键。
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
    if (open && event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      close();
      return;
    }
    if (!items) return;
    if (event.key === "Tab" && open) {
      close();
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return;
    if (!open && (event.key === "Home" || event.key === "End")) return;
    event.stopPropagation();
    event.preventDefault();
    if (!open) {
      lastOnOpen.current = event.key === "ArrowUp";
      setOpen(true);
      return;
    }
    if (!panel.current) return;
    const buttons = enabledItems(panel.current);
    if (!buttons.length) return;
    const index = buttons.findIndex((button) => button === document.activeElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return (
    <>
      <button
        ref={trigger}
        className={className}
        type="button"
        aria-label={label}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup={role}
        title={title ?? label}
        aria-controls={open ? id : undefined}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          event.stopPropagation();
          lastOnOpen.current = false;
          setOpen((value) => !value);
        }}>
        {children}
      </button>
      {open && (
        <section
          ref={panel}
          id={id}
          className={cx(
            `
              surface-popover scrollbar fixed inset-auto m-0 w-max overflow-x-hidden overflow-y-auto
              rounded-xl bg-popover/90! p-1.5 text-xs shadow-black/30 outline-none
              motion-safe:transition-[opacity,scale] motion-safe:duration-150 motion-safe:ease-out
              starting:scale-95 starting:opacity-0
            `,
            panelClassName
          )}
          role={role}
          tabIndex={-1}
          aria-label={label}
          onKeyDown={onKeyDown}
          onClick={(e) => e.stopPropagation()}>
          {items ? (
            <MenuItems close={close} items={items} />
          ) : typeof content === "function" ? (
            content(close)
          ) : (
            content
          )}
        </section>
      )}
    </>
  );
}
