import { radioLyrics } from "@mahiru/ui/wins/main/lib/radio-lyrics";
const lyric: NeteaseLyricModel = {
  rmExisted: true,
  tlExisted: true,
  noteExisted: true,
  duration: 14000,
  embeds: [{ t: 0, position: 0, c: [{ tx: "作曲" }, { tx: " 甲" }] }],
  data: [
    {
      startTime: 6200.1,
      endTime: 7100,
      isBG: true,
      romanLyric: "hana",
      translatedLyric: "花",
      translations: [
        { language: "en", text: "flower" },
        { language: "zh", text: "花" }
      ],
      words: [
        { startTime: 6200.1, endTime: 7100, word: "花", romanWord: "hana" },
        { startTime: 6200.1, endTime: 7100, word: "（はな）", inlineNote: true }
      ]
    }
  ]
};
it("制作信息、多语言、对唱和注音沿用经典布局，保留原模型", () => {
  const before = structuredClone(lyric);
  const { lines } = radioLyrics(lyric, true, true, true, ["en", "zh"]);
  expect(lines[0]).toMatchObject({ credits: true, words: [{ text: "作曲 甲" }] });
  expect(lines.at(-1)).toMatchObject({
    secondary: true,
    translations: ["flower", "花"],
    roman: "hana",
    words: [{ text: "花", start: 6200, end: 7100, note: "はな" }]
  });
  expect(radioLyrics(lyric, false, false, true).lines.at(-1)).toMatchObject({
    translations: ["花"],
    roman: "",
    words: [{ note: "" }]
  });
  expect(lyric).toEqual(before);
});
it("无歌词、无翻译、零时长和前奏不会产生无效时间戳", () => {
  expect(radioLyrics(undefined, false, false, false)).toEqual({ tips: "", lines: [] });
  const l = lyric.data[0]!;
  const data = radioLyrics(
    { ...lyric, embeds: [], data: [l, { ...l, startTime: 8200, endTime: 8200 }] },
    false,
    false,
    false
  );
  expect(data.lines[0]?.wait).toBe(true);
  expect(data.lines.at(-1)?.translations).toEqual([]);
});
