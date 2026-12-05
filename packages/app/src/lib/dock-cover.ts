import { app, nativeImage } from "electron";
import { Log } from "@/lib/log";
import { MainIPC } from "@mahiru/ipc/main";
import { MainPathResolver } from "@/lib/path-resolver";
import { loadNowPlayingCover } from "@/lib/now-playing-cover";
import type { NativeImage } from "electron";

const ICON_SIZE = 256;

/** macOS 播放时用当前专辑封面替换 Dock 图标。 */
export class MainDockCover {
  private static unlisten: Undefinable<() => void>;
  /** 等主窗口同步持久化偏好，再决定是否取图，避免启动时短暂覆盖已关闭的设置。 */
  private static enabled = false;
  private static playingCover: Undefinable<string>;
  private static requestedCover: Undefinable<string>;
  private static revision = 0;
  private static showingCover = false;
  private static mask: Undefinable<Buffer>;

  static register() {
    const dock = app.dock;
    if (process.platform !== "darwin" || !dock || this.unlisten) return;
    this.unlisten = MainIPC.MessageChannel.listen("bus_deliver_track_meta", ({ track, status }) => {
      this.playingCover = status === "playing" ? track?.detail?.al?.picUrl || undefined : undefined;
      void this.sync();
    });
    // 开发环境的宿主是 Electron.app，启动时也要用与安装包同一尺寸的 AiraMusic 图标。
    if (!app.isPackaged) this.restoreAppIcon(dock);
  }

  static setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (this.unlisten) void this.sync();
  }

  static dispose() {
    if (!this.unlisten) return;
    this.unlisten();
    this.unlisten = undefined;
    this.playingCover = undefined;
    void this.sync();
  }

  private static async sync() {
    const dock = app.dock;
    const cover = this.enabled ? this.playingCover : undefined;
    if (!dock || cover === this.requestedCover) return;
    this.requestedCover = cover;
    const revision = ++this.revision;

    try {
      // 进入另一张专辑、暂停或关闭设置后，立刻清除原有封面。相同专辑连播保留当前图标。
      if (this.showingCover) {
        this.restoreAppIcon(dock);
        this.showingCover = false;
      }
      if (!cover) return;

      const image = await loadNowPlayingCover(cover);
      // 等图期间可能经历暂停、关闭、切歌后切回；只有最近一次状态转换可以写 Dock。
      if (revision !== this.revision) return;

      const icon = image && this.makeIcon(image);
      if (!icon) {
        this.requestedCover = undefined;
        return;
      }
      dock.setIcon(icon);
      this.showingCover = true;
    } catch (err) {
      if (cover && revision === this.revision) this.requestedCover = undefined;
      Log.warn("dock", "failed to update the dock icon", err);
    }
  }

  private static restoreAppIcon(dock: NonNullable<typeof app.dock>) {
    // Electron 在 macOS 将空 NativeImage 转成 nil，让 AppKit 清除覆盖并恢复安装包图标。
    // 这样恢复时仍由系统选择原本的图标外观，开发环境则回到启动时使用的图标。
    dock.setIcon(app.isPackaged ? nativeImage.createEmpty() : MainPathResolver.macDockIconPath);
  }

  private static makeIcon(image: NativeImage): Undefinable<NativeImage> {
    const { width, height } = image.getSize();
    const size = Math.min(width, height);
    const square = image.crop({
      x: Math.floor((width - size) / 2),
      y: Math.floor((height - size) / 2),
      width: size,
      height: size
    });
    const pixels = square.resize({ width: ICON_SIZE, height: ICON_SIZE }).toBitmap();
    // 只取 macOS 安装包图标的透明度，让专辑封面沿用相同的圆角和透明边距。
    const mask = (this.mask ??= nativeImage
      .createFromPath(MainPathResolver.macDockIconPath)
      .resize({ width: ICON_SIZE, height: ICON_SIZE })
      .toBitmap());
    if (mask.length !== ICON_SIZE * ICON_SIZE * 4 || pixels.length !== mask.length) return;

    // Electron 位图使用预乘 alpha 的 BGRA，颜色和 alpha 必须一起乘遮罩，边缘才不会出现暗线。
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const coverage = mask[offset + 3]! / 255;
      pixels[offset] = Math.round(pixels[offset]! * coverage);
      pixels[offset + 1] = Math.round(pixels[offset + 1]! * coverage);
      pixels[offset + 2] = Math.round(pixels[offset + 2]! * coverage);
      pixels[offset + 3] = Math.round(pixels[offset + 3]! * coverage);
    }
    const icon = nativeImage.createFromBitmap(pixels, { width: ICON_SIZE, height: ICON_SIZE });
    return icon.isEmpty() ? undefined : icon;
  }
}
