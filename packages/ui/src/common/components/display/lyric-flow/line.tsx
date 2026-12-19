import {
  memo,
  useRef,
  type FC,
  useMemo,
  useCallback,
  type MouseEvent,
  useLayoutEffect,
  type KeyboardEvent
} from "react";
import { displayWords, lineTranslations } from "@/common/lib/lyric-text";
import LyricEmbedContent, {
  type LyricArtistClick
} from "@/common/components/display/lyric/lyric-embed";
import type { WatchWords } from "@/common/lib/lyric-playback";
import type { LyricLineExtended } from "@/common/components/display/lyric/utils";

type Paint = (time: number) => void;
export type WatchLyricTime = (paint: Paint) => () => void;

export interface FlowLineOptions {
  hasRm?: boolean;
  hasTl?: boolean;
  rmActive?: boolean;
  tlActive?: boolean;
  noteActive?: boolean;
  watchWords: WatchWords;
  watchTime: WatchLyricTime;
  tlLanguages?: readonly string[];
  crossAlign?: "left" | "right" | "center";
  onArtistClick?: LyricArtistClick;
  onWordClick?: NormalFunc<[startTime: number]>;
}

interface FlowLineProps extends FlowLineOptions {
  active?: boolean;
  details?: boolean;
  segment?: boolean;
  selectable?: boolean;
  line: LyricLineExtended;
}

const splitPhrases = new WeakMap<
  ReturnType<typeof displayWords>,
  ReturnType<typeof displayWords>[]
>();
function phraseGroups(words: ReturnType<typeof displayWords>, segment: boolean) {
  if (!segment || words.length < 2) return [words];
  const cached = splitPhrases.get(words);
  if (cached) return cached;
  const total = words.reduce((sum, { word }) => sum + word.word.trim().length, 0);
  if (total < 10) {
    const single = [words];
    splitPhrases.set(words, single);
    return single;
  }
  let offset = 0;
  let split = 0;
  let best = 0;
  for (let index = 1; index < words.length; index++) {
    const before = words[index - 1]!.word;
    const after = words[index]!.word;
    const text = before.word.trimEnd();
    offset += text.trimStart().length;
    if (offset < 2 || total - offset < 2) continue;
    // 只在已有词边界断句。英文单词、罗马音和词内的注音与原词一起保留。
    const strength = /\n\s*$/u.test(before.word)
      ? 3
      : /[，。？！、；,.!?;…]$/u.test(text)
        ? 2
        : after.startTime - before.endTime >= 360
          ? 1
          : 0;
    const score = strength ? strength - Math.abs(offset / Math.max(1, total) - 0.5) : 0;
    if (score > best) {
      best = score;
      split = index;
    }
  }
  const result = split ? [words.slice(0, split), words.slice(split)] : [words];
  splitPhrases.set(words, result);
  return result;
}

const FlowLyricLine: FC<FlowLineProps> = ({
  onWordClick,
  onArtistClick,
  line,
  hasRm,
  hasTl,
  rmActive,
  tlActive,
  crossAlign,
  noteActive,
  watchWords,
  tlLanguages,
  active = false,
  details = true,
  segment = false,
  selectable = false
}) => {
  const content = useRef<HTMLSpanElement>(null);
  const words = useMemo(
    () => displayWords(line.words, details && !!noteActive, false),
    [line.words, details, noteActive]
  );
  const phrases = useMemo(() => phraseGroups(words, segment), [words, segment]);
  const translations = details && hasTl && tlActive ? lineTranslations(line, tlLanguages) : [];

  useLayoutEffect(() => {
    const root = content.current;
    if (!root || !active || words.length < 2) return;
    const spans = root.querySelectorAll<HTMLElement>("[data-flow-word]");
    const ink = new Int16Array(spans.length).fill(-1);
    return watchWords(line, (index, fill, singing, rise) => {
      const span = spans[index]!;
      // 千分进度可能先于真实结束时刻舍入到 100%，演唱状态要独立结算。
      if (span.hasAttribute("data-singing") !== singing)
        span.toggleAttribute("data-singing", singing);
      if (ink[index] === fill) return;
      ink[index] = fill;
      const phase = fill === 0 ? "pending" : fill === 1000 ? "done" : "moving";
      if (span.dataset["fill"] !== phase) span.dataset["fill"] = phase;
      span.style.setProperty("--flow-word-progress", fill / 10 + "%");
      if (rise) span.style.setProperty("--flow-word-rise", rise + "em");
      else if (span.style.getPropertyValue("--flow-word-rise"))
        span.style.removeProperty("--flow-word-rise");
    });
  }, [active, phrases, watchWords, words, line]);

  const seek = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const selection = selectable ? window.getSelection() : null;
      if (
        selection &&
        !selection.isCollapsed &&
        event.currentTarget.closest(".lyric-flow__list")?.contains(selection.anchorNode)
      )
        return;
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-flow-word]")
          : null;
      onWordClick?.(target ? Number(target.dataset["flowWord"]) : line.startTime);
    },
    [line.startTime, onWordClick, selectable]
  );
  const seekWithKeyboard = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      onWordClick?.(line.startTime);
    },
    [line.startTime, onWordClick]
  );
  if (line.embeds) {
    return (
      <LyricEmbedContent
        entries={line.embeds}
        crossAlign={crossAlign}
        onArtistClick={onArtistClick}
      />
    );
  }

  const text = (
    <>
      <span
        ref={content}
        className="lyric-flow__words"
        data-timed={words.length > 1}
        data-active={active || undefined}>
        {phrases.map((phrase, index) => (
          <span key={index} className="lyric-flow__phrase">
            {phrase.map(({ note, word }, wordIndex) =>
              note ? (
                <ruby key={wordIndex} className="lyric-flow__ruby" data-flow-word={word.startTime}>
                  <span className="lyric-flow__word">{word.word}</span>
                  <rt>
                    <span>{note}</span>
                  </rt>
                </ruby>
              ) : (
                <span key={wordIndex} className="lyric-flow__word" data-flow-word={word.startTime}>
                  {word.word}
                </span>
              )
            )}
          </span>
        ))}
      </span>
      {details && hasRm && rmActive && line.romanLyric && (
        <span className="lyric-flow__reading" dir="auto">
          {line.romanLyric}
        </span>
      )}
      {translations.map((translation, index) => (
        <span key={index} className="lyric-flow__reading" dir="auto" lang={translation.language}>
          {translation.text}
        </span>
      ))}
    </>
  );
  if (selectable && onWordClick) {
    return (
      <div
        className="lyric-flow__line"
        tabIndex={0}
        role="button"
        onClick={seek}
        onKeyDown={seekWithKeyboard}>
        {text}
      </div>
    );
  }
  return onWordClick ? (
    <button className="lyric-flow__line" type="button" onClick={seek}>
      {text}
    </button>
  ) : (
    <div className="lyric-flow__line">{text}</div>
  );
};

export default memo(FlowLyricLine);
