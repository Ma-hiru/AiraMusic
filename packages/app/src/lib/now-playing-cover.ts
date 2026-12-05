import { nativeImage } from "electron";
import { Log } from "@/lib/log";
import type { NativeImage } from "electron";

const COVER_SIZE = 256;
const COVER_TIMEOUT_MS = 5000;

/** Dock 和切歌通知复用同一张缩略图。同专辑连播时也只解码一次。 */
let latestCover: Optional<{ url: string; image: Promise<Nullable<NativeImage>> }>;

export function loadNowPlayingCover(picUrl: string): Promise<Nullable<NativeImage>> {
  const url = resolveCoverURL(picUrl);
  if (latestCover?.url === url) return latestCover.image;

  const cover = { url, image: fetchCover(url) };
  latestCover = cover;
  // 失败只影响当前请求，恢复播放或再次切到这个专辑时仍可重新拉取。
  void cover.image.then((image) => {
    if (!image && latestCover === cover) latestCover = undefined;
  });
  return cover.image;
}

async function fetchCover(url: string): Promise<Nullable<NativeImage>> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(COVER_TIMEOUT_MS) });
    if (!response.ok) return null;

    const image = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()));
    return image.isEmpty() ? null : image;
  } catch (err) {
    Log.debug("now-playing-cover", "cover unavailable", err);
    return null;
  }
}

/** 统一取缩略图，去掉 NetEase 图片 URL 自带的裁剪参数。 */
function resolveCoverURL(picUrl: string) {
  try {
    const url = new URL(picUrl);
    url.searchParams.delete("type");
    url.searchParams.set("param", `${COVER_SIZE}y${COVER_SIZE}`);
    return url.toString();
  } catch {
    return picUrl;
  }
}
