import { useReducedMotion } from "motion/react";
import { RendererFormat } from "@/common/lib/format";
import type { LyricRow } from "@/common/lib/lyric-timeline";
import type { WatchWords } from "@/common/lib/lyric-playback";

import Words from "./words";
import Readings from "./readings";
import LyricEmbedContent from "../lyric/lyric-embed";
import WindowedList from "../lyric-shared/windowed-list";
import { readingCount, type useLyricClock, type SyncedLyricProps } from "./use-lyric-clock";

function waitLabel(row: LyricRow) {
  return row.order === 0 ? "前奏" : "间奏";
}

export function TrackReadings({ row, options }: { row: LyricRow; options: SyncedLyricProps }) {
  // 三点是正文，文字提示只占一个译文位置，不随开启的语种数重复。
  if (row.kind === "wait")
    return readingCount(options) > 0 ? (
      <span className="lyric-reading">{waitLabel(row)}</span>
    ) : null;
  if (row.kind === "credit") return null;
  return <Readings {...options} line={row.line} />;
}

type ListProps = { options: SyncedLyricProps; clock: ReturnType<typeof useLyricClock> };

export function LyricList({ clock, options }: ListProps) {
  const {
    watch,
    moment,
    timeline: { rows }
  } = clock;
  const active = new Set(moment.active);
  const anchor = moment.anchor;
  const smooth = !useReducedMotion();
  return (
    <WindowedList className="lyric-scroll-list" rows={rows} smooth={smooth} anchor={anchor?.order}>
      {(row, index) => {
        const { line } = row;
        return (
          <div
            key={index}
            data-anchor={anchor === row || undefined}
            aria-current={active.has(row) || undefined}>
            <time>{RendererFormat.duration(line.startTime / 1000, "s")}</time>
            <div>
              {line.embeds ? (
                <LyricEmbedContent entries={line.embeds} onArtistClick={options.onArtistClick} />
              ) : row.kind === "wait" ? (
                waitLabel(row)
              ) : (
                <>
                  <Words
                    line={line}
                    watch={watch}
                    noteActive={options.noteActive}
                    onWordClick={options.onWordClick}
                  />
                  <Readings {...options} line={line} />
                </>
              )}
            </div>
          </div>
        );
      }}
    </WindowedList>
  );
}

interface TrackRowProps {
  row: LyricRow;
  watch: WatchWords;
  followLine?: boolean;
  options: Pick<SyncedLyricProps, "noteActive" | "onWordClick" | "onArtistClick">;
}

/** 署名沿用可点击的歌手信息，整组提供一个有宽度的时间区间供横卷测量。
 *  三个点则共享逐词进度、拖动和点击定位，不另开倒计时或切换场景。 */
export function TrackRow({ row, watch, options, followLine }: TrackRowProps) {
  const { kind, line } = row;
  if (line.embeds) {
    return (
      <div
        className="lyric-credit"
        data-end={line.endTime}
        data-word={line.endTime > line.startTime ? line.startTime : undefined}>
        <LyricEmbedContent entries={line.embeds} onArtistClick={options.onArtistClick} />
      </div>
    );
  }
  return (
    <Words
      line={line}
      watch={watch}
      followLine={followLine}
      noteActive={options.noteActive}
      label={kind === "wait" ? waitLabel(row) : undefined}
      onWordClick={options.onWordClick}
    />
  );
}
