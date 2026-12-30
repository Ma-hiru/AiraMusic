import type { Track } from "@mahiru/ui-native";
import type { MessageData } from "@mahiru/ipc/types";

export function nativeTrack(track: NeteaseTrackModel): Track {
  return {
    id: BigInt(track.id),
    title: track.name,
    duration_ms: Number.isFinite(track.dt)
      ? Math.max(0, Math.min(0xffffffff, Math.round(track.dt)))
      : 0,
    translate_title: track.tns?.[0] ?? "",
    alias_title: track.alia?.[0] ?? "",
    album: {
      id: BigInt(track.al?.id ?? 0),
      name: track.al?.name ?? "",
      pic_url: track.al?.picUrl ?? ""
    },
    artists: (track.ar ?? []).map((artist) => ({
      id: BigInt(artist.id ?? 0),
      name: artist.name,
      alias_name: artist.alias?.[0] ?? "",
      translate_name: artist.tns?.[0] ?? "",
      avatar_url: ""
    }))
  };
}

export function nativeLyrics(lyric: MessageData<"bus_deliver_track_meta">["lyric"]) {
  // Spotlight 只需逐行文本与秒数。Radio 打开时单独同步完整逐字时间轴。
  return (lyric?.data ?? [])
    .filter((line) => !line.isBlank && !line.isBG && Number.isFinite(line.startTime))
    .map((line) => ({
      seconds: Math.max(0, line.startTime / 1000),
      text: line.words
        .filter((w) => !w.inlineNote)
        .map((w) => w.word)
        .join("")
        .trim(),
      translation: line.translatedLyric ?? ""
    }))
    .filter((line) => line.text)
    .sort((a, b) => a.seconds - b.seconds);
}
