import { extendLyric } from "@/common/components/display/lyric/utils";
import { lyricLanguageCode, preferredLyricLanguage } from "@/common/lib/lyric-language";
import type { NormalEventMaps } from "@mahiru/ipc/types";

type Lyrics = Extract<
  NormalEventMaps["event_native_radio_data"]["data"],
  { Lyrics: unknown }
>["Lyrics"];
const ms = (n: number) =>
  Number.isFinite(n) ? Math.max(0, Math.min(0xffffffff, Math.round(n))) : 0;

// 与经典歌词共用间奏、制作信息和 LRC 尾行处理，只传窗口实际显示的语言。
export function radioLyrics(
  lyric: Optional<NeteaseLyricModel>,
  roman: boolean,
  notes: boolean,
  translations: boolean,
  languages?: string[]
): Lyrics {
  const lines = extendLyric(lyric?.data ?? [], lyric?.embeds, lyric?.duration);
  return {
    tips: lyric?.tips ?? "",
    lines: lines.map((line) => {
      const words: Lyrics["lines"][number]["words"] = [];
      const source =
        line.embeds?.map((entry) => ({
          word: entry.c.map((part) => part.tx).join(""),
          startTime: line.startTime,
          endTime: line.endTime
        })) ?? line.words;
      for (let i = 0; i < source.length; i++) {
        const w: LyricWord = source[i]!;
        if (w.inlineNote) continue;
        let note = "";
        if (notes) {
          for (let j = i + 1; j < line.words.length && line.words[j]?.inlineNote; j++)
            note += line.words[j]!.word;
          note =
            note
              .trim()
              .replace(/^[（(](.*)[）)]$/, "$1")
              .trim() ||
            w.romanWord?.trim() ||
            "";
        }
        words.push({
          text: w.word,
          note,
          start: ms(w.startTime),
          end: ms(Math.max(w.startTime, w.endTime))
        });
      }
      const selected = languages ?? [
        preferredLyricLanguage(line.translations?.map(lyricLanguageCode) ?? [])
      ];
      return {
        start: ms(line.startTime),
        end: ms(Math.max(line.startTime, line.endTime)),
        words,
        wait: !!line.wait,
        credits: !!line.embeds,
        // isBackChorus 也包含对唱，按原始 TTML 标记区分主声部和背景人声。
        duet: !!line.isDuet && !line.isBG,
        secondary: !!(line.isBG || line.isDuet || line.isBackChorus),
        translations: !translations
          ? []
          : line.translations?.length
            ? line.translations
                .filter((t) => selected.includes(lyricLanguageCode(t)) && t.text.trim())
                .map((t) => t.text)
            : line.translatedLyric
              ? [line.translatedLyric]
              : [],
        roman: roman ? (line.romanLyric ?? "") : ""
      };
    })
  };
}
