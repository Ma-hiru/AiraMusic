import { memo, useRef, useMemo, type MouseEvent, useLayoutEffect } from "react";
import { displayWords } from "@/common/lib/lyric-text";
import type { WatchWords } from "@/common/lib/lyric-playback";

interface Props {
  label?: string;
  line: LyricLine;
  watch: WatchWords;
  followLine?: boolean;
  noteActive?: Optional<boolean>;
  onWordClick?: (time: number) => void;
}

function Words({ onWordClick, line, label, watch, followLine, noteActive }: Props) {
  const content = useRef<HTMLButtonElement>(null);
  const words = useMemo(() => displayWords(line.words, !!noteActive), [line.words, noteActive]);
  useLayoutEffect(() => {
    const el = content.current;
    if (!el || !words.length || (words.length === 1 && !followLine)) return;
    const spans = el.querySelectorAll<HTMLElement>("[data-word]");
    const progress = new Array<number>(words.length).fill(-1);
    // 竖读的侧线与字色共享一份进度。悬停只在 CSS 覆盖侧线，移开时自动恢复。
    return watch(line, (i, fill) => {
      if (progress[i] === fill) return;
      progress[i] = fill;
      const token = spans[i]!;
      const phase = fill === 0 ? "pending" : fill === 1000 ? "done" : "moving";
      if (token.dataset["fill"] !== phase) token.dataset["fill"] = phase;
      token.style.setProperty("--sung", fill / 10 + "%");
    });
  }, [line, words, watch, followLine]);
  function click(event: MouseEvent) {
    const selection = window.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      event.currentTarget.closest(".lyric-scroll-list")?.contains(selection.anchorNode)
    )
      return;
    const word =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-word]") : null;
    onWordClick?.(word ? Number(word.dataset["word"]) : line.startTime);
  }
  return (
    <button
      ref={content}
      className="lyric-words"
      type="button"
      aria-label={label}
      data-timed={words.length > 1}
      onClick={click}>
      {words.map(({ note, word }, index) => (
        <span
          key={index}
          className="lyric-token"
          data-end={word.endTime}
          data-word={word.startTime}>
          {note ? (
            <ruby>
              <span>{word.word}</span>
              <rt data-latin={/\p{Script=Latin}/u.test(note)}>
                <span>{note}</span>
              </rt>
            </ruby>
          ) : (
            <span>{word.word}</span>
          )}
        </span>
      ))}
    </button>
  );
}

export default memo(Words);
