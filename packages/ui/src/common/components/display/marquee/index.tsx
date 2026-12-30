import { cx } from "@emotion/css";
import { memo, useRef, type FC, createElement, type ReactNode } from "react";
import { useMarquee, type MarqueeOpts } from "@/common/hooks/use-marquee";

type MarqueeTag = "p" | "h1" | "h2" | "h3" | "h4" | "div" | "span";

// 副本仍接收指针事件，但键盘和读屏只访问原件。
function skipTabStops(copy: null | HTMLSpanElement) {
  if (!copy) return;
  const sync = () => {
    for (const item of copy.querySelectorAll<HTMLElement>(
      "a, button, input, select, textarea, summary, [tabindex], [contenteditable]"
    )) {
      if (item.getAttribute("tabindex") !== "-1") item.tabIndex = -1;
    }
  };
  sync();
  // 子组件可能在副本挂载后才生成链接，或自行更新 tabIndex。保留鼠标点击能力。
  const observer = new MutationObserver(sync);
  observer.observe(copy, {
    childList: true,
    subtree: true,
    attributeFilter: ["tabindex", "contenteditable"]
  });
  return () => observer.disconnect();
}

interface MarqueeProps {
  text?: string;
  show?: boolean;
  /** 渲染的标签，默认为 h1 */
  as?: MarqueeTag;
  className?: string;
  children?: ReactNode;
  options?: MarqueeOpts;
  itemClassName?: string;
  onClick?: NormalFunc;
}

const Marquee: FC<MarqueeProps> = ({
  className,
  onClick,
  text,
  options,
  children,
  as = "h1",
  show = true,
  itemClassName
}) => {
  const titleRef = useRef<Nullable<HTMLElement>>(null);
  const { distance } = useMarquee(titleRef, {
    ...options,
    disable: !show || options?.disable || (!text && !children)
  });
  if ((!text && !children) || !show) return null;
  const item = (
    <span className={cx("inline-block align-top", itemClassName)}>
      {text}
      {children}
    </span>
  );
  return createElement(
    as,
    {
      ref: titleRef,
      className: cx("whitespace-nowrap overflow-hidden max-w-full", className),
      title: text,
      onClick
    },
    <span className="relative inline-block w-max shrink-0 align-top">
      {item}
      {/* 只在溢出时挂载副本，复用 React 事件，辅助技术只读第一份。 */}
      {distance > 0 && (
        <span
          ref={skipTabStops}
          className="absolute top-0 w-max"
          style={{ left: distance }}
          aria-hidden="true">
          {item}
        </span>
      )}
    </span>
  );
};

export default memo(Marquee);
