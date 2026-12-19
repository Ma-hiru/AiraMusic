import { useState, useEffect } from "react";
import { Do } from "@/common/utils/do";
import { NeteaseAPISearch } from "@/common/netease/api";

export function useSearchRecommend() {
  const [defaultKeywords, setDefaultKeywords] =
    useState<Nullable<NeteaseAPI.NeteaseSearchDefaultKeywords>>(null);

  useEffect(() => {
    const controller = new AbortController();
    Do.interval(
      "search-recommend",
      async () => {
        const response = await NeteaseAPISearch.defaultKeywords();
        if (controller.signal.aborted) return;
        setDefaultKeywords(response.data);
      },
      { gap_ms: 60_000, exponential_backoff: true, exponential_backoff_max_times: 6 }
    );
    return () => {
      controller.abort();
      Do.clear_interval("search-recommend");
    };
  }, []);

  return defaultKeywords?.showKeyword ?? null;
}
