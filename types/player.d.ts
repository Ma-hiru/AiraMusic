interface Quality {
  br: number;
  vd: number;
  fid: number;
  sr?: number;
  size: number;
}

interface NeteaseTrackModel {
  /** 歌曲时长，单位为毫秒 */
  dt: number;
  id: number;
  /** 歌曲标题 */
  name: string;
  /** 别名列表，第一个别名会被显示作副标题 */
  alia: string[];
  tns?: string[];
  ar: {
    id: number;
    name: string;
    tns: string[];
    alias: string[];
  }[];
  al: {
    id: number;
    pic: number;
    name: string;
    tns: string[];
    picUrl: string;
  };
  /**
   * 一些歌曲属性，用按位与操作获取对应位置的值
   *   8192 立体声?(不是很确定)
   *   131072 纯音乐
   *   262144 支持 杜比全景声(Dolby Atmos)
   *   1048576 脏标 🅴
   *   17179869184 支持 Hi-Res
   *   其他未知，理论上有从1到2^63共64种不同的信息
   *   专辑信息的mark字段也同理
   *   例子:id 1859245776 和 1859306637 为同一首歌，前者 mark & 1048576 == 1048576,后者 mark &   1048576 == 0，因此前者是脏版。
   * */
  mv: number;
  no: number;
  pop: number;
  mark: number;
  h: null | Quality;
  l: null | Quality;
  m: null | Quality;
  fee: 0 | 1 | 4 | 8;
  hr: null | Quality;
  sq: null | Quality;
  publishTime: number;
  noCopyrightRcmd: any;
  originCoverType: 0 | 1 | 2;
  privilege: null | {
    /** 曲目 id。 */
    id: number;
    /** 付费类型标识（0 常见为免费，非 0 表示某种付费/VIP 限制，具体取值由服务端定义）。 */
    fee: number;
    /** 小于0时为灰色歌曲, 使用上传云盘的方法解灰后 st == 0。 */
    st: number;
    /** 播放权限/等级（play permission）。常用判断是 pl > 0 表示可播放，pl === 0 表示不可播放。具体值大小通常与允许的播放质量/权限粒度相关，需与 maxbr、fee 等联合判断。 */
    pl: number;
    /** 下载权限/等级，dl > 0 一般表示可下载。 */
    dl: number;
    /** 是否为云盘歌曲 */
    cs?: boolean;
    /** 当前帐号是否已购买/授权（数值/布尔，表示付费状态）。 */
    payed?: number;
    /** 额外的权限/标识字段（客户端常用来区分格式/位率限制等，具体含义不完全固定）。 */
    fl?: number;
    /*&* 允许的最大比特率（整数，单位通常为 bps）。 */
    maxbr?: number;
    /** 是否「由于版权保护，您所在的地区暂时无法使用。」 */
    toast?: boolean;
    /** 位掩码/标志位，可能包含多种权限或特殊标识（需查看具体实现确定各位含义）。 */
    flag?: number;
    /** 其余仍会影响可播状态但暂未明确定义的字段。 */
    bd: null;
    cp: number;
    code: number;
    chargeInfoList: { rate: number; chargeUrl: null; chargeType: number; chargeMessage: null }[];
    /** 当前用户的该歌曲最高下载音质 */
    dlLevels: null;
    dlLevel: string;
    downloadMaxbr: number;
    downloadMaxBrLevel: string;
    /** 免费用户的该歌曲播放音质 */
    flLevel: string;
    ignoreCache: null;
    freeTrialPrivilege: {
      listenType: null;
      playReason: null;
      resConsumable: boolean;
      userConsumable: boolean;
      cannotListenReason: null;
    };
    /** 歌曲最高音质 */
    pc: null;
    message: null;
    playMaxbr: number;
    maxBrLevel: string;
    paidBigBang: boolean;
    playMaxBrLevel: string;
    /** 当前用户的该歌曲最高试听音质 */
    rscl: null;
    sp: number;
    subp: number;
    plLevels: null;
    plLevel: string;
    preSell: boolean;
    realPayed: number;
    rightSource: number;
  };
}

interface NeteasePlaylistCreatorModel {
  userId: number;
  nickname: string;
  avatarUrl: string;
  signature: string;
}

interface NeteasePlaylistSummaryModel {
  id: number;
  name: string;
  tags: string[];
  userId: number;
  privacy: number;
  playCount: number;
  createTime: number;
  trackCount: number;
  updateTime: number;
  coverImgUrl: string;
  subscribed: boolean;
  highQuality: boolean;
  subscribedCount: number;
  trackUpdateTime: number;
  description: Nullable<string>;
  trackNumberUpdateTime: number;
  creator: NeteasePlaylistCreatorModel;
}

/** 一个歌词单词 */
interface LyricWord {
  /** 单词的起始时间，单位为毫秒 */
  startTime: number;
  /** 单词的结束时间，单位为毫秒 */
  endTime: number;
  /** 单词内容 */
  word: string;
  /** 按词时间匹配的音译，可用于上方注音 */
  romanWord?: string;
  /** 是否为内嵌注释，比如日文汉字的平假名和片假名 */
  inlineNote?: boolean;
}

/** 一条带语言标识的翻译轨道。 */
interface LyricTranslation {
  /** 完整语言标识，例如 en、zh-Hans；未标注语言时省略。 */
  text: string;
  language?: string;
  words?: LyricWord[];
}

interface LyricEmbed {
  /** 在原始歌词字符串中的行号，从 0 开始，保留同时间记录的顺序。 */
  position: number;
  /** 网易云原始时间，单位毫秒；负数表示开头的制作信息。 */
  t: number;
  c: {
    tx: string;
    /** 头像 URL，源数据未提供时省略。 */
    li?: string;
    /** 歌手等资源的原始引用，源数据未提供时省略。 */
    or?: string;
  }[];
}

/** 一行歌词，存储多个单词。 */
interface LyricLine {
  /**
   * 该行的所有单词
   * 如果是 LyRiC 等只能表达一行歌词的格式，这里就只会有一个单词且通常其始末时间和本结构的 `startTime` 和 `endTime` 相同
   */
  words: LyricWord[];
  /** 该行的翻译歌词，将会显示在主歌词行的下方 */
  translatedLyric: string;
  /** 多语言翻译；兼容只有 translatedLyric 的历史歌词。 */
  translations?: LyricTranslation[];
  /** 该行的音译歌词，将会显示在翻译歌词行的下方 */
  romanLyric: string;
  /** 句子的起始时间，单位为毫秒 */
  startTime: number;
  /** 句子的结束时间，单位为毫秒 */
  endTime: number;
  /** 是否为空白行 */
  isBlank?: boolean;
  /** 是否为 和声/对唱 行 */
  isBackChorus?: boolean;
  /** 背景歌词行(TTML) */
  isBG?: boolean;
  /** 是否为对唱歌词行(TTML) */
  isDuet?: boolean;
}

type NeteaseLyricModel = {
  id?: number;
  tips?: string;
  /** 是否选用了实验性 TTML 补充库。 */
  isLocalTTML?: boolean;
  /** 制作信息等嵌入内容，与演唱歌词分开保存。 */
  embeds?: LyricEmbed[];
  /** 歌曲时长，单位毫秒，用于展示层约束最后一条嵌入内容。 */
  data: LyricLine[];
  duration?: number;
  rmExisted: boolean;
  tlExisted: boolean;
  noteExisted: boolean;
  placeholder?: boolean;
};

type NeteaseTrackRecordSourceType = "fm" | "album" | "other" | "playlist" | "intelligence";

type NeteaseTrackRecordSourceTypeDetail = "album" | "artist" | "search" | "history" | "playlist";
