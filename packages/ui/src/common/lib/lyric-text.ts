import { lyricLanguageCode, preferredLyricLanguage } from "@/common/lib/lyric-language";

type DisplayWord = { note: string; word: LyricWord };
// 缓存跟随当前歌曲的词数组一起释放。接唱保留原始空格，横卷和竖读需要补出
// 拉丁词之间的可见间距，否则拖动定位与实际字框不一致。注音开关不改变词序。
const prepared = new WeakMap<LyricWord[], DisplayWord[][]>();
export function displayWords(words: LyricWord[], noteActive: boolean, repairSpace = true) {
  const key = Number(noteActive) + Number(repairSpace) * 2;
  let variants = prepared.get(words);
  if (!variants) prepared.set(words, (variants = []));
  const cached = variants[key];
  if (cached) return cached;
  const result: { note: string; word: LyricWord }[] = [];
  for (const word of words) {
    if (!word.inlineNote) result.push({ word, note: "" });
    else if (noteActive && result.length) result.at(-1)!.note += word.word;
  }
  // 部分逐词源把英语单词之间的空格保存成有时长的空字符串。只在两个
  // 西文单词之间恢复可见的空格，保留时间戳和原始模型，也不拆开汉字、假名。
  if (repairSpace)
    for (let i = 1; i < result.length - 1; i++) {
      const item = result[i]!;
      if (
        item.word.word === "" &&
        /[\p{Script=Latin}\d]$/u.test(result[i - 1]!.word.word) &&
        /^[\p{Script=Latin}\d]/u.test(result[i + 1]!.word.word)
      ) {
        item.word = { ...item.word, word: " " };
      }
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
  variants[key] = result;
  return result;
}

type Translation = { text: string; language?: string };
// 同一行只记住最近一次语言组合，切换布局或反复回看不会无限积累语言组合。
const translated = new WeakMap<
  LyricLine,
  { items: Translation[]; languages?: readonly string[] }
>();
export function lineTranslations(line: LyricLine, tlLanguages?: readonly string[]) {
  const cached = translated.get(line);
  if (
    cached &&
    (cached.languages === tlLanguages ||
      (tlLanguages &&
        cached.languages?.length === tlLanguages.length &&
        tlLanguages.every((lang, i) => lang === cached.languages![i])))
  )
    return cached.items;
  let items: Translation[];
  if (!line.translations?.length)
    items = line.translatedLyric ? [{ text: line.translatedLyric }] : [];
  else {
    const languages = tlLanguages ?? [
      preferredLyricLanguage(line.translations.map(lyricLanguageCode))
    ];
    items = line.translations.filter(
      (t) => t.text.trim() && languages.includes(lyricLanguageCode(t))
    );
  }
  translated.set(line, { languages: tlLanguages, items });
  return items;
}
