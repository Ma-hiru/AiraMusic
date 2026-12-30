import { useState, useEffect } from "react";
import { NeteaseLyric } from "@/common/netease/models";

export function useStableLyricInstanceFromBus(
  lyricData: Optional<NeteaseLyric | NeteaseLyricModel>
) {
  const [lyric, setLyric] = useState<Nullable<NeteaseLyric>>(null);

  useEffect(() => {
    if (!lyricData) return setLyric(null);
    const newLyric = new NeteaseLyric(lyricData);
    setLyric((current) => (current?.key === newLyric.key ? current : newLyric));
  }, [lyricData]);

  return lyric;
}
