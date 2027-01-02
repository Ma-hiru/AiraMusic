import { Log } from "@/common/lib/log";

import { MpvAudio } from "./mpv";
import RendererPlayerAudio from "./audio";

export type PlayerAudio = MpvAudio | RendererPlayerAudio;

// 主进程已等待子进程就绪，这里的时间只覆盖 IPC、WS 握手和首包。
const STARTUP_TIMEOUT_MS = 10_000;

/**
 * 收到首包快照才算初始化成功
 * 只在创建 Core 前选择一次后端，后续单曲加载失败
 * 仍交给播放状态机处理，避免在 mpv 仍持有音源时又启动一份 Web Audio
 */
export async function createPlayerAudio(): Promise<PlayerAudio> {
  let mpv: MpvAudio | undefined;
  try {
    mpv = new MpvAudio();
    await mpv.connect(STARTUP_TIMEOUT_MS);
    if (!mpv.connected) throw new Error("播放器在初始化期间断开");
    Log.info("Player", "mpv 初始化成功");
    return mpv;
  } catch (error) {
    mpv?.close();
    Log.warn("Player", "mpv 初始化失败，本次使用 Web Audio", error);
    return new RendererPlayerAudio();
  }
}
