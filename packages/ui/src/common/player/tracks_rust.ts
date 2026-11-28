import { Log } from "@/common/lib/log";
import { NeteaseTrack, NeteaseTrackRecord } from "@/common/netease/models";
import type { QueueItem } from "@mahiru/player/browser";

export function toQueueItem(record: NeteaseTrackRecord): QueueItem {
  const detail = record.detail;
  return {
    trackId: record.id,
    origin: { kind: record.sourceName, sourceId: record.sourceID || null },
    summary: {
      name: detail.name,
      artists: detail.artist,
      album: detail.al.name,
      durationMs: detail.dt,
      coverUrl: detail.al.picUrl || null
    }
  };
}

function fromSummary(item: QueueItem) {
  const summary = item.summary;
  return new NeteaseTrack({
    id: item.trackId,
    name: summary?.name || String(item.trackId),
    dt: summary?.durationMs ?? 0,
    ar: (summary?.artists ?? []).map((name) => ({ id: 0, name, tns: [], alias: [] })),
    al: { id: 0, name: summary?.album ?? "", pic: 0, picUrl: summary?.coverUrl ?? "", tns: [] },
    alia: [],
    fee: 0,
    mark: 0,
    mv: 0,
    no: 0,
    originCoverType: 0,
    pop: 0,
    publishTime: 0,
    noCopyrightRcmd: null,
    h: null,
    hr: null,
    l: null,
    m: null,
    sq: null,
    privilege: null
  });
}

/**
 * 队列与历史先用 Rust 提供的摘要构造可同步访问的行。当前曲目优先补全，
 * 列表打开后再批量读取详情，保留服务指定的项目、顺序和来源。
 */
export class PlayerTracks {
  private readonly details = new Map<number, NeteaseTrack>();
  private readonly pending = new Set<number>();
  private readonly requested = new Map<number, number>();
  private account?: number;
  private controller = new AbortController();
  private scheduled = false;

  constructor(private readonly onHydrated: (ids: ReadonlySet<number>) => void) {}

  setAccount(id: number) {
    if (this.account === id) return;
    const initialized = this.account !== undefined;
    this.account = id;
    this.controller.abort();
    this.controller = new AbortController();
    if (initialized) this.details.clear();
    this.pending.clear();
    this.requested.clear();
  }

  remember(records: readonly NeteaseTrackRecord[]) {
    for (const record of records) {
      if (record.detail.privilege) this.details.set(record.id, record.detail);
    }
  }

  record(item: QueueItem) {
    return new NeteaseTrackRecord({
      detail: this.details.get(item.trackId) ?? fromSummary(item),
      sourceName: item.origin.kind,
      sourceID: item.origin.sourceId ?? 0
    });
  }

  hydrate(ids: readonly number[]) {
    const now = Date.now();
    for (const id of ids) {
      if (!this.details.has(id) && (this.requested.get(id) ?? 0) <= now) this.pending.add(id);
    }
    if (this.scheduled || this.pending.size === 0) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const missing = [...this.pending];
      this.pending.clear();
      for (const id of missing) this.requested.set(id, now + 60_000);
      const signal = this.controller.signal;
      if (!missing.length) return;
      void import("@/common/netease/services/track")
        .then(({ default: tracks }) => tracks.ids(missing, 100, 3, signal))
        .then((tracks) => {
          if (signal.aborted) return;
          for (const track of tracks) {
            this.details.set(track.id, track);
            this.requested.delete(track.id);
          }
          if (tracks.length) this.onHydrated(new Set(tracks.map((track) => track.id)));
        })
        .catch((error: unknown) => {
          if (!signal.aborted) Log.debug("player detail hydration", error);
        });
    });
  }

  dispose() {
    this.controller.abort();
    this.pending.clear();
  }
}
