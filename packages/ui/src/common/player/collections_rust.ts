import { Listenable } from "@/common/utils/listenable";
import {
  NeteaseTrack,
  NeteaseHistoryRecord,
  type NeteaseTrackRecord
} from "@/common/netease/models";
import type { PlayerQueue, PlayerCommand, PlayerHistory } from "@mahiru/player/browser";

import { toQueueItem, PlayerTracks } from "./tracks_rust";

type Execute = (command: PlayerCommand) => Promise<unknown>;
export const emptyQueue: PlayerQueue = {
  entries: [],
  order: [],
  current: null,
  repeat: "off",
  shuffle: false,
  markId: "",
  version: 0
};

export class RemotePlaylist extends Listenable<"currentChange"> {
  private snapshot = emptyQueue;
  private ordered: NeteaseTrackRecord[] = [];
  private raw: NeteaseTrackRecord[] = [];
  private records = new Map<number, NeteaseTrackRecord>();

  constructor(
    private readonly tracks: PlayerTracks,
    private readonly execute: Execute
  ) {
    super();
    this.setUpdateMode("microtask");
  }

  get mark_id() {
    return this.snapshot.markId;
  }
  get listVersion() {
    return this.snapshot.version;
  }
  get repeat() {
    return this.snapshot.repeat;
  }
  set repeat(mode: PlayerQueue["repeat"]) {
    void this.execute({ type: "repeat", mode });
  }
  get shuffle() {
    return this.snapshot.shuffle;
  }
  set shuffle(enabled: boolean) {
    void this.execute({ type: "shuffle", enabled });
  }

  apply(queue: PlayerQueue, force = false) {
    const previous = this.snapshot;
    if (queue === previous && !force) return;
    this.snapshot = queue;
    if (previous.entries !== queue.entries || force) {
      this.raw = queue.entries.map((item) => this.tracks.record(item));
      this.records = new Map(this.raw.map((record) => [record.id, record]));
    }
    if (previous.order !== queue.order || previous.entries !== queue.entries || force) {
      this.ordered = queue.order.flatMap((id) => this.records.get(id) ?? []);
    }
    this.executeListeners(previous.current !== queue.current ? "currentChange" : undefined);
  }

  list() {
    this.tracks.hydrate(this.snapshot.order);
    return this.ordered;
  }
  listRaw() {
    this.tracks.hydrate(this.snapshot.order);
    return this.raw;
  }
  pos() {
    return this.snapshot.current === null ? -1 : this.snapshot.order.indexOf(this.snapshot.current);
  }
  current() {
    return this.records.get(this.snapshot.current ?? -1) ?? null;
  }
  locate(value?: null | number | NeteaseTrackRecord) {
    return this.snapshot.order.indexOf(typeof value === "number" ? value : (value?.id ?? -1));
  }
  check(pos: number | NeteaseTrackRecord = this.pos()) {
    if (typeof pos !== "number") return this.locate(pos) >= 0;
    return (pos >= 0 && pos < this.ordered.length) || (pos === -1 && this.ordered.length > 0);
  }
  same(records: NeteaseTrackRecord[], markId?: string) {
    return (
      records.length === this.raw.length &&
      ((markId && markId === this.mark_id) ||
        records.every(
          (track, i) => track.id === this.raw[i]?.id && track.sourceID === this.raw[i]?.sourceID
        ))
    );
  }
  replace(
    records: NeteaseTrackRecord[],
    position: number | NeteaseTrackRecord = -1,
    markId?: string
  ) {
    this.tracks.remember(records);
    void this.execute({
      type: "queueReplace",
      entries: records.map(toQueueItem),
      markId,
      trackId: (typeof position === "number" ? records[position]?.id : position.id) ?? null
    });
    return this;
  }
  add(record: NeteaseTrackRecord, position: "end" | "next") {
    this.tracks.remember([record]);
    void this.execute({ type: "queueAdd", entry: toQueueItem(record), position });
    return this;
  }
  addAndPlay(record: NeteaseTrackRecord) {
    this.tracks.remember([record]);
    return this.execute({
      type: "queueAdd",
      entry: toQueueItem(record),
      position: "next",
      play: true
    });
  }
  addList(records: NeteaseTrackRecord[]) {
    this.tracks.remember(records);
    void this.execute({ type: "queueAddList", entries: records.map(toQueueItem) });
    return this;
  }
  remove(position: number | NeteaseTrackRecord) {
    const id = typeof position === "number" ? this.ordered[position]?.id : position.id;
    if (id !== undefined) void this.execute({ type: "queueRemove", trackId: id });
    return this;
  }
  clear() {
    void this.execute({ type: "queueClear" });
    return this;
  }
  jump(position: number | NeteaseTrackRecord) {
    const id = typeof position === "number" ? this.ordered[position]?.id : position.id;
    if (id !== undefined) void this.execute({ type: "queueSelect", trackId: id });
    return this;
  }
  next(force = true) {
    if (force || this.repeat !== "one") void this.execute({ type: "next" });
    return this;
  }
  last(force = true) {
    if (force || this.repeat !== "one") void this.execute({ type: "previous" });
    return this;
  }
  [Symbol.iterator]() {
    return this.list()[Symbol.iterator]();
  }
}

export class RemoteHistory extends Listenable {
  private history?: PlayerHistory;
  private records: NeteaseHistoryRecord[] = [];
  readonly maxLength = 500;

  constructor(
    private readonly tracks: PlayerTracks,
    private readonly execute: Execute
  ) {
    super();
    this.setUpdateMode("microtask");
  }

  get list() {
    this.tracks.hydrate(this.history?.list.map((item) => item.track.trackId) ?? []);
    return this.records;
  }
  get count() {
    return this.records.length;
  }

  apply(history: PlayerHistory, force = false) {
    if (this.history === history && !force) return;
    this.history = history;
    this.records = history.list.map((item) =>
      NeteaseHistoryRecord.fromTrack(
        this.tracks.record(item.track),
        Math.floor(item.playedMs / 1000),
        item.playedAtMs
      )
    );
    this.executeListeners();
  }

  locate(record: number | NeteaseHistoryRecord) {
    return this.records.findIndex(
      (item) => item.id === (typeof record === "number" ? record : record.id)
    );
  }
  clear() {
    void this.execute({ type: "historyClear" });
  }
  remove(record: number | NeteaseHistoryRecord) {
    void this.execute({
      type: "historyRemove",
      trackId: typeof record === "number" ? record : record.id
    });
  }
  toSearchStruct() {
    return NeteaseTrack.toSearchStructString(this.list.map((record) => record.detail));
  }
}
