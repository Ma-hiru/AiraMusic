import { RendererCache } from "@/common/lib/cache";
import { RendererFormat } from "@/common/lib/format";
import { NeteaseAPIWiki } from "@/common/netease/api";
import { NeteaseTrackWiki } from "@/common/netease/models";

/** 歌曲音乐百科信息，变化不频繁，宽松缓存 */
export default class _NeteaseTrackWikiSource {
  //region cache
  private static readonly cacheKey = "netease_track_wiki_v1";

  private static buildCacheKey(id: number) {
    return `${_NeteaseTrackWikiSource.cacheKey}_${id}`;
  }

  private static storeCache(id: number, wiki: NeteaseTrackWiki) {
    const key = _NeteaseTrackWikiSource.buildCacheKey(id);
    RendererCache.memory.setOne<NeteaseTrackWiki>(key, wiki);
    return RendererCache.service.object.setOne<NeteaseTrackWiki>({
      id: key,
      data: wiki
    });
  }

  private static async getCache(id: number) {
    const key = _NeteaseTrackWikiSource.buildCacheKey(id);
    const memory = RendererCache.memory.getOne<NeteaseTrackWiki>(key);
    if (memory) return memory;
    const cache = await RendererCache.service.object.getOne<NeteaseTrackWiki>(
      key,
      RendererFormat.timeLimit(7, "d")
    );
    return cache ? NeteaseTrackWiki.fromObject(cache) : null;
  }
  //endregion

  static async id(id: number, signal?: AbortSignal): Promise<NeteaseTrackWiki> {
    signal?.throwIfAborted();
    const cache = await _NeteaseTrackWikiSource.getCache(id);
    signal?.throwIfAborted();
    if (cache) return cache;

    const response = await NeteaseAPIWiki.songWikiSummary(id, signal);
    signal?.throwIfAborted();
    const wiki = NeteaseTrackWiki.fromNeteaseAPI(response);

    void _NeteaseTrackWikiSource.storeCache(id, wiki);
    return wiki;
  }
}
