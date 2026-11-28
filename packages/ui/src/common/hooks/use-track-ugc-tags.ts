import { useRef, useState, useEffect, startTransition } from "react";
import { RendererFormat } from "@/common/lib/format";
import { NeteaseAPIWiki } from "@/common/netease/api";
import { useCacheRequest } from "@/common/utils/cache";

export function useTrackUgcTags(id: Optional<number>) {
  const [tags, setTags] = useState<string[]>([]);
  const buildCacheKey = useRef((id: number) => `track.ugc.tag:${id}`).current;
  const ugcSongRequestCache = useCacheRequest(NeteaseAPIWiki.ugcSong, buildCacheKey, "memory");
  useEffect(() => {
    if (!id) {
      setTags([]);
      return;
    }

    let cancel = false;
    ugcSongRequestCache(id).then((res) => {
      if (cancel) return;
      const tags: string[] = [];
      if (res.data.language && res.data.language !== "未知") tags.push(res.data.language);
      if (Array.isArray(res.data.mvIds) && res.data.mvIds.length > 0) tags.push("MV");
      if (res.data.publishTime) tags.push(RendererFormat.time(res.data.publishTime));
      startTransition(() => setTags(tags));
    });

    return () => {
      cancel = true;
    };
  }, [id, ugcSongRequestCache]);

  return tags;
}
