import { useRef, type MouseEvent, useLayoutEffect, type PointerEvent } from "react";

interface Action {
  finish: (cancelled: boolean) => void;
  move: (event: PointerEvent<HTMLElement>, dx: number, dy: number) => void;
}

interface Drag {
  x: number;
  y: number;
  id: number;
  action: Action;
  moved: boolean;
  resume?: () => void;
}

/**
 * 在明确拖动前保留原生按钮点击、键盘激活和焦点。只有越过阈值才捕获指针，
 * 且仅拦截这次手势合成的 click，防止松手后又触发一次点击跳转。
 */
export function useLyricDrag(
  begin: (event: PointerEvent<HTMLElement>) => Action | undefined,
  hold?: () => void | (() => void)
) {
  const drag = useRef<Drag>(undefined);
  const suppress = useRef(false);
  useLayoutEffect(
    () => () => {
      drag.current?.resume?.();
      drag.current = undefined;
    },
    []
  );
  const finish = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    drag.current = undefined;
    if (!d.moved) return;
    suppress.current = true;
    d.action.finish(event.type !== "pointerup");
    d.resume?.();
  };
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || event.isPrimary === false) return;
      suppress.current = false;
      const action = begin(event);
      drag.current = action
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, action, moved: false }
        : undefined;
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d || event.pointerId !== d.id) return;
      // 鼠标在阈值以内移出容器后松开，不应该在下一次悬停时开始拖动。
      if (event.buttons === 0 && event.pointerType === "mouse") {
        finish(event);
        return;
      }
      const dx = event.clientX - d.x,
        dy = event.clientY - d.y;
      if (!d.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        d.moved = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        d.resume = hold?.() || undefined;
      }
      d.action.move(event, dx, dy);
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (suppress.current && event.detail > 0) {
        suppress.current = false;
        event.stopPropagation();
        event.preventDefault();
      }
    }
  };
}
