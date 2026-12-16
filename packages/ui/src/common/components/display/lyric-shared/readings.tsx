import { lineTranslations } from "@/common/lib/lyric-text";

import type { SyncedLyricProps } from "./use-lyric-clock";

type Props = { line: LyricLine } & Pick<
  SyncedLyricProps,
  "lyric" | "rmActive" | "tlActive" | "tlLanguages"
>;

export default function Readings({ line, lyric, rmActive, tlActive, tlLanguages }: Props) {
  const { rmExisted: hasRm, tlExisted: hasTl } = lyric ?? {};
  const translations = hasTl && tlActive ? lineTranslations(line, tlLanguages) : [];

  return (
    <>
      {hasRm && rmActive && line.romanLyric && (
        <span className="lyric-reading" dir="auto">
          {line.romanLyric}
        </span>
      )}
      {translations.map((translation, index) => (
        <span key={index} className="lyric-reading" dir="auto" lang={translation.language}>
          {translation.text}
        </span>
      ))}
    </>
  );
}
