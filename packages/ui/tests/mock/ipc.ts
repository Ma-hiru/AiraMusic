import { vi } from "vitest";

export function init() {}

export const RendererIPC = {
  NormalChannel: {
    send: () => Promise.resolve()
  },
  MessageChannel: {
    listen: vi.fn(() => vi.fn()),
    send: vi.fn()
  },
  _init: vi.fn()
};
