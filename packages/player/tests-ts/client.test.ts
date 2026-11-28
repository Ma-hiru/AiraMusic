import { it, vi, expect } from "vitest";

import { PlayerClient, type PlayerState } from "../browser";

class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING;
  readonly sent: Record<string, unknown>[] = [];

  send(payload: string) {
    this.sent.push(JSON.parse(payload));
  }

  open() {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }

  receive(payload: object) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }
}

const state: PlayerState = {
  queue: {
    entries: [{ trackId: 10, origin: { kind: "other", sourceId: null } }],
    order: [10],
    current: 10,
    repeat: "off",
    shuffle: false,
    markId: "queue",
    version: 1
  },
  history: { list: [] },
  current: { trackId: 10, origin: { kind: "other", sourceId: null } },
  transport: {
    status: "paused",
    positionMs: 2_000,
    durationMs: 60_000,
    bufferedMs: 0,
    playedMs: 0,
    sessionId: 1,
    seekable: true,
    cached: false,
    error: null,
    seekVersion: 0,
    endedSessionId: null
  },
  volume: 0.5,
  muted: false,
  deviceId: null,
  quality: "320K",
  preference: "320K",
  userId: 0,
  mode: "normal",
  colors: null,
  lyric: null
};

const initial = { type: "snapshot", version: 1, state };

function setup() {
  const connections: FakeSocket[] = [];
  const bootstrap = vi.fn(async () => ({ endpoint: "ws://127.0.0.1/ws", token: "test" }));
  const client = new PlayerClient(bootstrap, () => {
    const socket = new FakeSocket();
    connections.push(socket);
    return socket as unknown as WebSocket;
  });
  return { client, connections, bootstrap };
}

it("shares bootstrap and applies changes synchronously before completing a command", async () => {
  const { client, bootstrap, connections } = setup();
  const listener = vi.fn();
  const unsubscribe = client.subscribe(listener);
  try {
    client.start();
    const command = client.execute({ type: "repeat", mode: "all" });
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    expect(bootstrap).toHaveBeenCalledOnce();
    const socket = connections[0]!;
    socket.open();
    expect(socket.sent).toEqual([{ type: "hello", version: 1, token: "test" }]);
    socket.receive(initial);
    const entries = client.state?.queue.entries;
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
    socket.receive({
      type: "update",
      state: { queueState: { current: 10, repeat: "all", shuffle: false } }
    });
    socket.receive({ type: "ack", requestId: socket.sent[1]?.["requestId"], ok: true });
    await command;
    expect(client.state?.queue.repeat).toBe("all");
    expect(client.state?.queue.entries).toBe(entries);
    expect(listener.mock.calls.map(([, reset]) => reset)).toEqual([true, false]);
    unsubscribe();
    socket.receive({ type: "update", state: { muted: true } });
    expect(client.state?.muted).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

it("reacquires a snapshot and spectrum subscription without replaying an unconfirmed next", async () => {
  const { client, connections } = setup();
  const spectrum = vi.fn();
  client.subscribeSpectrum(spectrum);
  client.setSpectrumFps(25);
  try {
    client.start();
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    const old = connections[0]!;
    old.open();
    old.receive(initial);
    const pending = client.execute({ type: "next" });
    const failed = expect(pending).rejects.toThrow("操作结果未知");
    await vi.waitFor(() =>
      expect(old.sent.some((item) => (item["command"] as { type?: string })?.type === "next")).toBe(
        true
      )
    );
    old.close();
    await failed;
    expect(spectrum).toHaveBeenLastCalledWith(null);

    await vi.waitFor(() => expect(connections).toHaveLength(2));
    const fresh = connections[1]!;
    fresh.open();
    fresh.receive({ ...initial, state: { ...state, userId: 5 } });
    old.receive({ type: "update", state: { userId: 77 } });
    await vi.waitFor(() => expect(fresh.sent).toHaveLength(2));
    expect(client.state?.userId).toBe(5);
    expect(fresh.sent[1]?.["command"]).toEqual({ type: "spectrum", fps: 25 });
    const frame = { sessionId: 1, sampleRate: 48_000, bands: [0.4] };
    fresh.receive({ type: "spectrum", frame });
    expect(spectrum).toHaveBeenLastCalledWith(frame);
  } finally {
    client.dispose();
  }
});
