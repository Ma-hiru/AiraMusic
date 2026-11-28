import { NeteaseTrackWiki } from "@mahiru/ui/common/netease/models";

type WikiSummaryResponse = Parameters<typeof NeteaseTrackWiki.fromNeteaseAPI>[0];
type WikiSummaryBlock = WikiSummaryResponse["data"]["blocks"][number];
type WikiSummaryCreative = NonNullable<WikiSummaryBlock["creatives"]>[number];

function buildResponse(
  creatives: WikiSummaryCreative[]
): WikiSummaryResponse {
  return {
    code: 200,
    data: {
      blocks: [
        { code: "SONG_PLAY_ABOUT_MUSIC_MEMORY", creatives: [] },
        { code: "SONG_PLAY_ABOUT_SONG_BASIC", creatives }
      ]
    }
  };
}

const songBasicCreatives: WikiSummaryCreative[] = [
  {
    creativeType: "songTag",
    resources: [
      {
        resourceType: "melody_style",
        uiElement: {
          mainTitle: {
            title: "原声带-动画片原声",
            action: {
              clickAction: {
                targetUrl:
                  "orpheus://rnpage?resId=rn-genre&component=rn-genre&route=detail&tagId=1376"
              }
            }
          }
        }
      },
      {
        resourceType: "melody_style",
        uiElement: {
          mainTitle: {
            title: "流行-华语流行",
            action: {
              clickAction: {
                targetUrl:
                  "orpheus://rnpage?resId=rn-genre&component=rn-genre&route=detail&tagId=1020"
              }
            }
          }
        }
      },
      // 同一曲风重复出现时只保留一条
      {
        resourceType: "melody_style",
        uiElement: { mainTitle: { title: "流行-华语流行" } }
      },
      // 非曲风资源应被忽略
      { resourceType: "other", uiElement: { mainTitle: { title: "无关资源" } } }
    ]
  },
  {
    creativeType: "songBizTag",
    resources: [
      { uiElement: { mainTitle: { title: "热血励志" } } },
      { uiElement: { mainTitle: { title: "热血励志" } } }
    ]
  },
  { creativeType: "language", uiElement: { textLinks: [{ text: "国语" }] } },
  { creativeType: "bpm", uiElement: { textLinks: [{ text: "64" }] } },
  {
    creativeType: "songAward",
    uiElement: { buttons: [{ text: "6项" }] },
    resources: [{ uiElement: { mainTitle: { title: "第30届东方风云榜" } } }]
  },
  {
    creativeType: "entertainment",
    resources: [
      { uiElement: { mainTitle: { title: "动画《英雄联盟：双城之战》主题曲" } } }
    ]
  },
  {
    creativeType: "sheet",
    uiElement: { buttons: [{ text: "25个" }] },
    resources: [{ resourceType: "sheet_music" }]
  }
];

it("parses the song basic block into a wiki model", () => {
  const wiki = NeteaseTrackWiki.fromNeteaseAPI(buildResponse(songBasicCreatives));

  expect(wiki.styles).toEqual([
    { name: "原声带-动画片原声", tagId: 1376 },
    { name: "流行-华语流行", tagId: 1020 }
  ]);
  expect(wiki.styleNames).toEqual(["原声带-动画片原声", "流行-华语流行"]);
  expect(wiki.tags).toEqual(["原声带-动画片原声", "流行-华语流行"]);
  expect(wiki.bizTags).toEqual(["热血励志"]);
  expect(wiki.language).toBe("国语");
  expect(wiki.bpm).toBe(64);
  expect(wiki.awards).toEqual(["第30届东方风云榜"]);
  expect(wiki.awardCount).toBe(6);
  expect(wiki.entertainments).toEqual(["动画《英雄联盟：双城之战》主题曲"]);
  expect(wiki.sheetCount).toBe(25);
});

it("returns empty values when the basic block is missing", () => {
  const wiki = NeteaseTrackWiki.fromNeteaseAPI({
    code: 200,
    data: { blocks: [{ code: "SONG_PLAY_ABOUT_MUSIC_MEMORY" }] }
  });

  expect(wiki.styles).toEqual([]);
  expect(wiki.tags).toEqual([]);
  expect(wiki.bizTags).toEqual([]);
  expect(wiki.language).toBeUndefined();
  expect(wiki.bpm).toBeUndefined();
  expect(wiki.awardCount).toBe(0);
  expect(wiki.sheetCount).toBe(0);
});

it("restores the model from a cached plain object", () => {
  const wiki = NeteaseTrackWiki.fromNeteaseAPI(buildResponse(songBasicCreatives));
  const restored = NeteaseTrackWiki.fromObject(JSON.parse(JSON.stringify(wiki)));

  expect(restored).toBeInstanceOf(NeteaseTrackWiki);
  expect(restored.tags).toEqual(wiki.tags);
  expect(restored.awardCount).toBe(6);
});
