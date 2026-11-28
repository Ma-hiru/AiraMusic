/** 音乐百科基础信息所在区块的 code */
const SongBasicBlockCode = "SONG_PLAY_ABOUT_SONG_BASIC";

export interface NeteaseTrackWikiStyle {
  /** 曲风名，形如「流行-华语流行」 */
  name: string;
  /** 该曲风在曲风页对应的 tagId */
  tagId?: number;
}

export interface NeteaseTrackWikiModel {
  /** 曲风，来自 creativeType 为 songTag 的区块 */
  styles: NeteaseTrackWikiStyle[];
  /** 每分钟节拍数 */
  bpm?: number;
  /** 推荐标签（情绪 / 场景），语义与曲风不同 */
  bizTags: string[];
  /** 歌曲语种 */
  language?: string;
  /** 获奖成就名称 */
  awards: string[];
  /** 获奖总数，接口以「6项」这类文本给出 */
  awardCount: number;
  /** 关联影视节目 */
  entertainments: string[];
  /** 乐谱数量 */
  sheetCount: number;
}

/**
 * 歌曲音乐百科信息 \
 * `/song/wiki/summary` 返回的是展示层结构，字段位置不统一，解析全部收敛在 {@link NeteaseTrackWiki.fromNeteaseAPI}
 * */
export class NeteaseTrackWiki implements NeteaseTrackWikiModel {
  //region NeteaseTrackWikiModel fields
  readonly styles: NeteaseTrackWikiStyle[];
  readonly bizTags: string[];
  readonly language?: string;
  readonly bpm?: number;
  readonly awards: string[];
  readonly awardCount: number;
  readonly entertainments: string[];
  readonly sheetCount: number;

  constructor(props: NeteaseTrackWikiModel) {
    this.styles = props.styles || [];
    this.bizTags = props.bizTags || [];
    this.language = props.language;
    this.bpm = props.bpm;
    this.awards = props.awards || [];
    this.awardCount = props.awardCount ?? this.awards.length;
    this.entertainments = props.entertainments || [];
    this.sheetCount = props.sheetCount ?? 0;
  }
  //endregion

  /** 曲风名列表 */
  get styleNames() {
    return this.styles.map((style) => style.name);
  }

  /** 标题区展示标签：仅曲风，语种属于另一维度，不混入 */
  get tags() {
    return this.styleNames;
  }

  //region static methods
  /**
   * 解析音乐百科简要信息 \
   * 该接口为展示层结构，字段缺失属正常情况，全部按可选处理
   */
  static fromNeteaseAPI(res: NeteaseAPI.NeteaseWikiSummaryResponse) {
    const block = res.data?.blocks?.find((b) => b.code === SongBasicBlockCode);
    const creatives = block?.creatives ?? [];
    const creativeOf = (type: string) =>
      creatives.find((c) => c.creativeType === type);

    const styles = (creativeOf("songTag")?.resources ?? [])
      .filter((r) => r.resourceType === "melody_style")
      .map(NeteaseTrackWiki.parseStyle)
      .filter((style): style is NeteaseTrackWikiStyle => style !== null);

    const bizTags = (creativeOf("songBizTag")?.resources ?? [])
      .map((r) => r.uiElement?.mainTitle?.title)
      .filter((tag): tag is string => !!tag);

    const awards = NeteaseTrackWiki.parseResourceNames(creativeOf("songAward"));
    const entertainments = NeteaseTrackWiki.parseResourceNames(
      creativeOf("entertainment")
    );
    const sheet = creativeOf("sheet");
    const sheetCount =
      NeteaseTrackWiki.parseCount(sheet?.uiElement?.buttons?.[0]?.text) ||
      (sheet?.resources?.length ?? 0);
    const bpmText = creativeOf("bpm")?.uiElement?.textLinks?.[0]?.text;
    const bpm = bpmText ? Number(bpmText) : NaN;

    return new NeteaseTrackWiki({
      styles: NeteaseTrackWiki.uniqueBy(styles, (style) => style.name),
      bizTags: NeteaseTrackWiki.uniqueBy(bizTags, (tag) => tag),
      language:
        creativeOf("language")?.uiElement?.textLinks?.[0]?.text ?? undefined,
      bpm: Number.isFinite(bpm) ? bpm : undefined,
      awards,
      awardCount:
        NeteaseTrackWiki.parseCount(
          creativeOf("songAward")?.uiElement?.buttons?.[0]?.text
        ) || awards.length,
      entertainments,
      sheetCount
    });
  }

  static fromObject(object: NeteaseTrackWikiModel) {
    return new NeteaseTrackWiki(object);
  }

  private static parseStyle(
    resource: NeteaseAPI.NeteaseWikiSummaryResource
  ): Nullable<NeteaseTrackWikiStyle> {
    const name = resource.uiElement?.mainTitle?.title;
    if (!name) return null;

    const targetUrl =
      resource.uiElement?.mainTitle?.action?.clickAction?.targetUrl ?? "";
    const tagId = Number(/[?&]tagId=(\d+)/.exec(targetUrl)?.[1]);

    return { name, tagId: Number.isFinite(tagId) ? tagId : undefined };
  }

  private static parseResourceNames(
    creative?: Nullable<NeteaseAPI.NeteaseWikiSummaryCreative>
  ) {
    return (creative?.resources ?? [])
      .map((r) => r.uiElement?.mainTitle?.title)
      .filter((name): name is string => !!name);
  }

  /** 接口把数量写成「6项」「25个」这类文本 */
  private static parseCount(text?: Nullable<string>) {
    const count = Number.parseInt(text ?? "", 10);
    return Number.isFinite(count) ? count : 0;
  }

  private static uniqueBy<T>(list: T[], key: NormalFunc<[T], string>) {
    const seen = new Set<string>();
    return list.filter((item) => {
      const value = key(item);
      if (seen.has(value)) return false;
      seen.add(value);
      return true;
    });
  }
  //endregion
}
