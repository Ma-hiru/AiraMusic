import { useState, useEffect } from "react";
import { Log } from "@/common/lib/log";
import { NeteaseServicesWiki } from "@/common/netease/services";
import type { NeteaseTrackWiki } from "@/common/netease/models";

/** 百科信息：进弹窗后异步补全，加载失败时静默降级，不影响基础信息展示 */
export function TrackWikiInfo({ songID }: { songID: number }) {
  const [wiki, setWiki] = useState<Nullable<NeteaseTrackWiki>>(null);

  useEffect(() => {
    const controller = new AbortController();
    NeteaseServicesWiki.id(songID, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setWiki(result);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        Log.warn("track-wiki-info.tsx", "get track wiki failed", err);
      });
    return () => controller.abort();
  }, [songID]);

  if (!wiki) return null;

  const lines = [
    { label: "曲风", value: wiki.styleNames.join("、") },
    {
      label: "语种",
      value: [wiki.language, wiki.bpm ? `${wiki.bpm} BPM` : undefined]
        .filter(Boolean)
        .join(" · ")
    },
    {
      label: "获奖",
      value: [wiki.awardCount ? `${wiki.awardCount} 项` : "", wiki.awards.join("、")]
        .filter(Boolean)
        .join(" · ")
    },
    { label: "影视", value: wiki.entertainments.join("、") },
    { label: "乐谱", value: wiki.sheetCount ? `${wiki.sheetCount} 份` : "" }
  ].filter((line) => !!line.value);

  if (!lines.length) return null;

  return (
    <div className="flex flex-col gap-1 border-t border-ink/10 pt-2">
      {lines.map(({ label, value }) => (
        <div key={label} className="flex min-w-0 gap-2 text-[11px] leading-4">
          <span className="w-8 shrink-0 opacity-45">{label}</span>
          <span className="min-w-0 flex-1 opacity-80" title={value}>
            {value}
          </span>
        </div>
      ))}
    </div>
  );
}
