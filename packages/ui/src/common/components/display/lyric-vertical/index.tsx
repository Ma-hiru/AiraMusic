import { LocateFixed } from "lucide-react";
import { useRef, useMemo, useState, useLayoutEffect, type CSSProperties } from "react";

import { captionRows, planColumns } from "./columns";
import { useColumnScroll } from "./use-column-scroll";
import { useLyricDrag } from "../lyric-shared/gesture";
import { TrackRow, LyricList, TrackReadings } from "../lyric-shared/auxiliary";
import {
  readingCount,
  useLyricClock,
  type SyncedLyricProps
} from "../lyric-shared/use-lyric-clock";

interface VerticalProps extends SyncedLyricProps {
  showProgressLine?: boolean;
}

export default function LyricVertical(options: VerticalProps) {
  const clock = useLyricClock(options, "vertical");
  if (options.showList) return <LyricList clock={clock} options={options} />;
  return <Columns clock={clock} options={options} />;
}

function Columns({
  clock,
  options
}: {
  options: VerticalProps;
  clock: ReturnType<typeof useLyricClock>;
}) {
  const {
    watch,
    moment,
    seekId,
    timeline: { rows, playback }
  } = clock;
  const { active, anchor } = moment;
  const [browse, setBrowse] = useState<number>();
  const wheel = useRef(-Infinity);
  const center = browse ?? anchor?.order ?? 0;
  const groups = useMemo(() => planColumns(rows, playback.layout), [rows, playback]);
  const band = browse === undefined ? groups[center] : undefined;
  const [padding, setPadding] = useState(6);
  const start = Math.max(0, Math.floor(center / 4) * 4 - padding);
  const columns = useMemo(() => rows.slice(start, start + 4 + 2 * padding), [rows, start, padding]);
  const view = useColumnScroll(
    band?.first ?? center,
    band?.last ?? center,
    browse ?? active[0]?.order ?? center,
    center,
    start,
    columns.length,
    seekId,
    setPadding
  );
  const focus = (index: number) => setBrowse(Math.max(0, Math.min(rows.length - 1, index)));
  const gesture = useLyricDrag(() => {
    const pitch = view.current?.querySelector<HTMLElement>("[data-column]")?.offsetWidth || 80;
    return {
      move(_, dx, dy) {
        focus(center + Math.round((Math.abs(dx) > Math.abs(dy) ? dx : -dy) / pitch));
      },
      finish(cancelled) {
        if (cancelled) setBrowse(browse);
      }
    };
  });
  // 翻页只改变浏览位置。即使浏览别处，正在唱的列仍按各自的时码持续涂色。
  useLayoutEffect(() => setBrowse(undefined), [rows, seekId]);
  const selected = browse === undefined && active.length ? active : rows.slice(center, center + 1);
  const captions = browse === undefined ? captionRows(moment) : selected;
  const readings = readingCount(options);
  const { onWordClick, onArtistClick, noteActive } = options;
  const trackOptions = useMemo(
    () => ({
      noteActive,
      onArtistClick,
      onWordClick(time: number) {
        setBrowse(undefined);
        onWordClick?.(time);
      }
    }),
    [noteActive, onWordClick, onArtistClick]
  );
  return (
    <div
      className="lyric-vertical"
      data-browsing={browse !== undefined}
      data-progress-line={!!options.showProgressLine}>
      <div
        ref={view}
        className="lyric-vertical__view"
        tabIndex={0}
        aria-label="竖读歌词"
        {...gesture}
        onWheel={(event) => {
          const delta =
            Math.abs(event.deltaX) > Math.abs(event.deltaY) ? -event.deltaX : event.deltaY;
          if (!delta || performance.now() - wheel.current < 175) return;
          wheel.current = performance.now();
          focus(center + Math.sign(delta));
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && browse !== undefined) setBrowse(undefined);
          else if (event.key === "ArrowLeft" || event.key === "ArrowDown") focus(center + 1);
          else if (event.key === "ArrowRight" || event.key === "ArrowUp") focus(center - 1);
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}>
        <div className="lyric-vertical__track">
          {columns.map((row) => {
            const singing = active.includes(row);
            const focused = selected.includes(row);
            return (
              <div
                key={row.order}
                style={{
                  opacity:
                    singing || focused
                      ? 1
                      : Math.max(0.26, 0.78 - Math.abs(row.order - center) * 0.09)
                }}
                data-focus={focused}
                data-kind={row.kind}
                data-active={singing}
                data-voice={row.voice}
                data-column={row.order}>
                <TrackRow
                  row={row}
                  watch={watch}
                  options={trackOptions}
                  followLine={options.showProgressLine}
                />
              </div>
            );
          })}
        </div>
      </div>
      {readings > 0 && (
        <div
          className="lyric-vertical__readings"
          style={{ "--reading-count": readings } as CSSProperties}
          data-multiple={readings > 1}>
          {captions.map((row) => (
            <div key={row.order} data-voice={row.voice}>
              <TrackReadings row={row} options={options} />
            </div>
          ))}
        </div>
      )}
      {browse !== undefined && (
        <button
          className="lyric-vertical__return"
          type="button"
          onClick={() => setBrowse(undefined)}>
          <LocateFixed size={14} />
          回到当前句
        </button>
      )}
    </div>
  );
}
