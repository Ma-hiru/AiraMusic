import { cx } from "@emotion/css";
import { memo, type FC, type ReactNode } from "react";

interface TagProps {
  label?: string;
  text: ReactNode;
  className?: string;
  onClick?: NormalFunc;
}

const Tag: FC<TagProps> = ({ className, onClick, text, label }) => {
  const classes = cx(
    `
      text-[8px] rounded-sm px-1
      text-center align-middle
      font-semibold opacity-80
      bg-primary-text text-primary
      leading-normal
    `,
    !text && "invisible",
    className
  );
  return onClick ? (
    <button className={classes} type="button" aria-label={label} onClick={onClick}>
      {text}
    </button>
  ) : (
    <div className={classes}>{text}</div>
  );
};

export default memo(Tag);
