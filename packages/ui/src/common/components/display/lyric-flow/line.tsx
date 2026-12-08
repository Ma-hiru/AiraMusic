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
import { lyricLanguageCode, preferredLyricLanguage } from "@/common/lib/lyric-language";
import LyricEmbedContent, {
  type LyricArtistClick
} from "@/common/components/display/lyric/lyric-embed";
import type { LyricLineExtended } from "@/common/components/display/lyric/utils";

type Paint = (time: number) => void;
export type WatchLyricTime = (paint: Paint) => () => void;

export interface FlowLineOptions {
  hasRm?: boolean;
  hasTl?: boolean;
  rmActive?: boolean;
  tlActive?: boolean;
  noteActive?: boolean;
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

function displayWords(words: LyricWord[], noteActive: boolean) {
  const result: { note: string; word: LyricWord }[] = [];
  for (const word of words) {
    if (!word.inlineNote) result.push({ word, note: "" });
    else if (noteActive && result.length) result.at(-1)!.note += word.word;
  }
  if (noteActive) {
    for (const item of result) {
      const note = item.note
        .trim()
        .replace(/^(?:\((.*)\)|（(.*)）)$/u, "$1$2")
        .trim();
      item.note = note || item.word.romanWord?.trim() || "";
    }
  }
  return result;
}

function phraseGroups(words: ReturnType<typeof displayWords>, segment: boolean) {
  if (!segment || words.length < 2) return [words];
  const total = words.reduce((sum, { word }) => sum + word.word.trim().length, 0);
  if (total < 10) return [words];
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
  return split ? [words.slice(0, split), words.slice(split)] : [words];
}

const FlowLyricLine: FC<FlowLineProps> = ({
  onWordClick,
  onArtistClick,
  line,
  hasRm,
  hasTl,
  rmActive,
  tlActive,
  watchTime,
  crossAlign,
  noteActive,
  tlLanguages,
  active = false,
  details = true,
  segment = false,
  selectable = false
}) => {
  const content = useRef<HTMLSpanElement>(null);
  const words = useMemo(
    () => displayWords(line.words, details && !!noteActive),
    [line.words, details, noteActive]
  );
  const phrases = useMemo(() => phraseGroups(words, segment), [words, segment]);
  const translations = useMemo(() => {
    if (!details || !hasTl || !tlActive) return [];
    if (!line.translations?.length) {
      return line.translatedLyric ? [{ text: line.translatedLyric, language: undefined }] : [];
    }
    const languages = tlLanguages ?? [
      preferredLyricLanguage(line.translations.map(lyricLanguageCode))
    ];
    return line.translations.filter(
      (translation) => translation.text.trim() && languages.includes(lyricLanguageCode(translation))
    );
  }, [details, hasTl, tlActive, tlLanguages, line.translations, line.translatedLyric]);

  useLayoutEffect(() => {
    const root = content.current;
    if (!root || !active || words.length === 0) return;
    const spans = Array.from(root.querySelectorAll<HTMLElement>("[data-flow-word]"));
    const ink = new Array<number>(spans.length).fill(-1);
    const singing = new Array<boolean | undefined>(spans.length);
    let firstPending = 0;
    let lastTime = Number.POSITIVE_INFINITY;
    // 逐词更新只写已经上屏的行。位置、注音和翻译由 React 维护，帧循环不触发重新排版。
    return watchTime((time) => {
      // 初次播放或回跳需要补齐、清除旧进度。向前播放时跳过已唱部分，在第一个未唱词处停止。
      const repaint = time < lastTime;
      if (repaint) firstPending = 0;
      lastTime = time;
      for (let index = firstPending; index < spans.length; index++) {
        const span = spans[index]!;
        const { word } = words[index]!;
        if (!repaint && time < word.startTime) break;
        const duration = word.endTime - word.startTime;
        const amount =
          words.length === 1 || duration <= 0
            ? Number(time >= word.startTime)
            : Math.min(1, Math.max(0, (time - word.startTime) / duration));
        const fill = Math.round(amount * 1000);
        const isSinging = words.length > 1 && time >= word.startTime && time < word.endTime;
        const changed = fill !== ink[index];
        if (changed) {
          ink[index] = fill;
          span.style.setProperty("--flow-word-progress", `${fill / 10}%`);
        }
        if (singing[index] !== isSinging) {
          singing[index] = isSinging;
          span.toggleAttribute("data-singing", isSinging);
        }
        if (changed && isSinging && duration >= 800) {
          span.style.setProperty("--flow-word-rise", `${Math.sin(Math.PI * amount) * -0.045}em`);
        }
        if (index === firstPending && fill === 1000 && !isSinging) firstPending++;
      }
    });
  }, [active, phrases, watchTime, words]);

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
