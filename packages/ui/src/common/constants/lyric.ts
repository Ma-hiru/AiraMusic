export class RendererLyricConstants {
  static getPreset(tips: string) {
    return <NeteaseLyricModel>{
      data: [
        {
          words: [
            {
              startTime: 0,
              endTime: 999999,
              word: tips
            }
          ],
          translatedLyric: "",
          romanLyric: "",
          startTime: 0,
          endTime: 999999
        }
      ],
      rmActive: false,
      tlActive: false,
      rmExisted: false,
      tlExisted: false,
      noteExisted: false,
      placeholder: true
    };
  }

  static get noLyricPreset() {
    return this.getPreset("暂无歌词");
  }

  static get pureMusicLyricPreset() {
    return this.getPreset("纯音乐，请欣赏");
  }

  static get loadErrorLyricPreset() {
    return this.getPreset("歌词加载失败");
  }

  // 判断历史旧数据
  static isPlaceholder(lyric: NeteaseLyricModel): boolean {
    if (lyric.placeholder) return true;
    const placeholderWords = new Set(["暂无歌词", "纯音乐，请欣赏", "歌词加载失败"]);
    const line = lyric.data?.[0];
    const word = line?.words[0];
    return (
      !!word && word.startTime === 0 && word.endTime === 999999 && placeholderWords.has(word.word)
    );
  }
}
