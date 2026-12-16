import { useMemo, type CSSProperties } from "react";

import Lane from "./lane";
import { planRibbon } from "./lanes";
import { LyricList } from "../lyric-shared/auxiliary";
import {
  readingCount,
  useLyricClock,
  type SyncedLyricProps
} from "../lyric-shared/use-lyric-clock";

export interface LyricRibbonProps extends SyncedLyricProps {
  onScrub?: (time: number) => void;
  onHold?: () => void | (() => void);
}

export default function LyricRibbon(options: LyricRibbonProps) {
  const clock = useLyricClock(options, "ribbon");
  const { watch, moment, timeline } = clock;
  const plan = useMemo(() => planRibbon(timeline.rows, timeline.playback.layout), [timeline]);
  const passage = moment.anchor && plan[moment.anchor.order];
  if (options.showList) return <LyricList clock={clock} options={options} />;
  const details = readingCount(options);
  return (
    <div
      className="lyric-ribbon"
      style={{ "--lanes": passage?.lanes.length ?? 1 } as CSSProperties}
      data-multiple={details > 1}
      data-readings={details > 0}>
      {passage?.lanes.map((rows, i) => (
        <Lane
          key={passage.first + "-" + i}
          index={i}
          rows={rows}
          watch={watch}
          moment={moment}
          options={options}
          registerLane={timeline.playback.registerLane}
        />
      ))}
    </div>
  );
}
