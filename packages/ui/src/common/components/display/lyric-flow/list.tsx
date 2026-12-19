import { RendererFormat } from "@/common/lib/format";

import type { FlowLine } from "./timeline";
import WindowedList from "../lyric-shared/windowed-list";
import FlowLyricLine, { type FlowLineOptions } from "./line";

interface FlowLyricListProps {
  anchor?: number;
  smooth: boolean;
  options: FlowLineOptions;
  rows: readonly FlowLine[];
  activeRows: ReadonlySet<number>;
}

export default function FlowLyricList({
  rows,
  anchor,
  smooth,
  options,
  activeRows
}: FlowLyricListProps) {
  return (
    <WindowedList className="lyric-flow__list" rows={rows} anchor={anchor} smooth={smooth}>
      {({ line, index }) => (
        <div
          key={index}
          className="lyric-flow__list-row"
          data-anchor={anchor === index || undefined}
          aria-current={activeRows.has(index) || undefined}>
          <time>{RendererFormat.duration(line.startTime / 1000, "s")}</time>
          {line.wait ? (
            <span className="lyric-flow__line">{index === 0 ? "前奏" : "间奏"}</span>
          ) : (
            <FlowLyricLine line={line} active={activeRows.has(index)} selectable {...options} />
          )}
        </div>
      )}
    </WindowedList>
  );
}
