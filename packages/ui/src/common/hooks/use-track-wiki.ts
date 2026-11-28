import { useState, useEffect, startTransition } from "react";
import { Log } from "@/common/lib/log";
import { NeteaseTrackWiki } from "@/common/netease/models";
import { NeteaseServicesWiki } from "@/common/netease/services";

/**
 * 获取歌曲的音乐百科信息 \
 * 请求与缓存由 NeteaseServicesWiki 承担，这里只处理组件生命周期内的取消与状态
 * */
export function useTrackWiki(id: Optional<number>) {
  const [wiki, setWiki] = useState<Nullable<NeteaseTrackWiki>>(null);

  useEffect(() => {
    if (!id) {
      setWiki(null);
      return;
    }

    let cancel = false;
    const controller = new AbortController();
    NeteaseServicesWiki.id(id, controller.signal)
      .then((result) => {
        if (cancel) return;
        startTransition(() => setWiki(result));
      })
      .catch((err) => {
        if (cancel) return;
        Log.warn("use-track-wiki.ts", "get track wiki failed", err);
        startTransition(() => setWiki(null));
      });

    return () => {
      cancel = true;
      controller.abort();
    };
  }, [id]);

  return wiki;
}
