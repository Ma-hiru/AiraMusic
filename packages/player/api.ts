import type { ClientRole } from "./bindings/ClientRole";

// 浏览器与主进程共用同一份 ts-rs 类型。此入口不加载 Node 子进程模块。
export type { Message } from "./bindings/Message";
export type { Request } from "./bindings/Request";
export type { AudioEvent } from "./bindings/AudioEvent";
export type { AudioState } from "./bindings/AudioState";
export type { ClientRole };
export type { AudioChange } from "./bindings/AudioChange";
export type { AudioOutput } from "./bindings/AudioOutput";
export type { AudioResult } from "./bindings/AudioResult";
export type { AudioStatus } from "./bindings/AudioStatus";
export type { BinaryFrame } from "./bindings/BinaryFrame";
export type { AudioCommand } from "./bindings/AudioCommand";
export type { BinaryFormat } from "./bindings/BinaryFormat";
export type { OutputDevice } from "./bindings/OutputDevice";
export type { Subscriptions } from "./bindings/Subscriptions";
export type { SpectrumOptions } from "./bindings/SpectrumOptions";

export interface PlayerConnection {
  endpoint: string;
  /** 第二个子协议含密钥。仅传给 WebSocket 构造函数，不写 URL、日志或持久化配置。 */
  protocols: [string, string];
}

/** 连接目标固定为本地服务。密钥经子协议传递，服务端只回显公开协议名。 */
export function playerSocketOptions(
  { key, port }: { key: string; port: number },
  role: ClientRole
): PlayerConnection {
  return {
    endpoint: `ws://127.0.0.1:${port}/ws?role=${role}`,
    protocols: ["aira-player-v1", `key.${key}`]
  };
}
