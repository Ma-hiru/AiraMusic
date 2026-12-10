import { memo, type FC, useState, useEffect, useCallback, useLayoutEffect } from "react";
import { Log } from "@/common/lib/log";
import { enumerate } from "@/common/utils/iter";
import { NeteaseImageSize } from "@/common/enum";
import { RendererWindow } from "@/common/lib/window";
import { NeteaseURL } from "@/common/netease/models";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { NeteaseServicesArtist } from "@/common/netease/services";

export type LyricArtistClick = NormalFunc<[id: number], void | Promise<unknown>>;

type LyricEmbedParsed = {
  t: number;
  position: number;
  c: { id?: number; name: string; init: boolean; avatar?: string }[];
};

const LyricEmbedContent: FC<{
  entries: LyricEmbed[];
  onArtistClick?: LyricArtistClick;
  crossAlign?: "left" | "right" | "center";
}> = ({ onArtistClick, entries, crossAlign = "left" }) => {
  const [embeds, setEmbeds] = useState<LyricEmbedParsed[]>([]);
  const onArtistClickRef = useLatestRef(onArtistClick);

  const onClick = useCallback(
    async (id: number) => {
      try {
        const onArtistClick = onArtistClickRef.current;
        if (onArtistClick) {
          await onArtistClick(id);
        } else {
          await RendererWindow.display.reactReadyAwait();
          RendererIPCMessageBus.display.deliver({ type: "artist", id });
        }
      } catch (error) {
        Log.warn("LyricEmbed", "打开歌手页面失败", id, error);
      }
    },
    [onArtistClickRef]
  );

  useLayoutEffect(() => {
    try {
      setEmbeds(
        entries.map((entry) => ({
          ...entry,
          c: entry.c.map((part) => ({
            name: part?.tx,
            avatar: NeteaseURL.setImageSize(part.li, NeteaseImageSize.xs),
            id: NeteaseURL.parseLyricEmbedArtist(part.or),
            init: false
          }))
        }))
      );
    } catch (err) {
      Log.error(err);
      setEmbeds([]);
    }
  }, [entries]);

  useEffect(() => {
    if (!embeds.length) return;
    const controller = new AbortController();

    fetchAvatar(embeds, controller.signal)
      .then((embeds) => embeds && setEmbeds(embeds))
      .catch((err) => {
        if (controller.signal.aborted) return;
        Log.error(err);
      });

    return () => {
      controller.abort();
    };
  }, [embeds]);

  return (
    <div className="flex w-full flex-col gap-1.5 font-semibold" data-lyric-embed>
      {embeds.map((embed) => (
        <div
          key={embed.position}
          className="flex flex-wrap items-center gap-y-1 whitespace-pre-wrap"
          style={{
            justifyContent:
              crossAlign === "center"
                ? "center"
                : crossAlign === "right"
                  ? "flex-end"
                  : "flex-start"
          }}>
          {embed.c.map(({ id, name, avatar }, index) => {
            const content = (
              <>
                {avatar && (
                  <img
                    className="relative top-[0.08em] inline-block size-[1em] [font-size:inherit]! rounded-full object-cover"
                    alt=""
                    src={avatar}
                    loading="lazy"
                  />
                )}
                <span>{name}</span>
              </>
            );
            return id ? (
              <button
                key={index}
                className="inline-flex items-center gap-1 rounded-sm hover:opacity-70 focus-visible:outline-1 cursor-pointer"
                type="button"
                title={`查看歌手：${name}`}
                onClick={async (e) => {
                  e.stopPropagation();
                  return onClick(id);
                }}>
                {content}
              </button>
            ) : (
              <span key={index} className="inline-flex items-center gap-1">
                {content}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};

export default memo(LyricEmbedContent);

async function fetchAvatar(
  _embeds: LyricEmbedParsed[],
  signal?: AbortSignal
): Promise<Nullable<LyricEmbedParsed[]>> {
  const paddings: Promise<Nullable<string>>[][] = _embeds.map(() => []);

  for (const [idx1, _embed] of enumerate(_embeds)) {
    for (const [idx2, { id, init, avatar }] of enumerate(_embed.c)) {
      if (init || !id || avatar) continue;
      paddings[idx1]![idx2] = NeteaseServicesArtist.avatar(id, signal);
    }
  }
  if (signal?.aborted) return null;

  const embeds = [..._embeds];
  let resolved = false;
  for (const [idx1, embed_padding] of enumerate(paddings)) {
    for (const [idx2, res] of enumerate(await Promise.allSettled(embed_padding))) {
      if (res.status === "fulfilled") {
        embeds[idx1]!.c[idx2]!.avatar = res.value ?? undefined;
        embeds[idx1]!.c[idx2]!.init = true;
        resolved = true;
      }
    }
  }

  return resolved ? embeds : null;
}
