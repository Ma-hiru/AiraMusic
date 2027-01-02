import { app } from "electron";
import { join } from "node:path";
import { MainRuntime } from "@/lib/runtime";

const isDev = MainRuntime.isDev;

export class MainPathResolver {
  static appPathJoin(...paths: string[]): string {
    return join(app.getAppPath(), ...paths);
  }

  static appResourcePathJoin(...paths: string[]) {
    return join(process.resourcesPath, ...paths);
  }

  static appUserDataJoin(...paths: string[]) {
    return join(app.getPath("userData"), "inner", ...paths);
  }

  static appLogoPath = isDev
    ? this.appPathJoin("assets", "logo.png")
    : this.appResourcePathJoin("assets", "logo.png");

  /** macOS 菜单栏模板图标（36×36，2x；只取 alpha，系统按亮暗上色） */
  static menuBarIconPath = isDev
    ? this.appPathJoin("assets", "menubar.png")
    : this.appResourcePathJoin("assets", "menubar.png");

  static preloadPath = isDev
    ? this.appPathJoin("dist", "preload", "index.cjs")
    : this.appResourcePathJoin("preload.cjs");

  static staticUIDir = isDev ? this.appPathJoin("../ui", "dist") : this.appResourcePathJoin("ui");

  static staticAssetsDir = isDev ? this.appPathJoin("assets") : this.appResourcePathJoin("assets");

  static macDockIconPath = join(this.staticAssetsDir, "logo-macos.png");

  static localhostCertPath = isDev
    ? this.appPathJoin("cert", "localhost-cert.pem")
    : this.appResourcePathJoin("cert", "localhost-cert.pem");

  static localhostKeyPath = isDev
    ? this.appPathJoin("cert", "localhost-key.pem")
    : this.appResourcePathJoin("cert", "localhost-key.pem");

  static storeServerBinaryPath = isDev
    ? this.appPathJoin(
        "../store/dist",
        process.platform === "win32" ? "aira-music-cache.exe" : "aira-music-cache"
      )
    : this.appResourcePathJoin(
        "bin",
        process.platform === "win32" ? "aira-music-cache.exe" : "aira-music-cache"
      );

  static playerBinaryPath = join(
    isDev ? this.appPathJoin("../player/dist") : this.appResourcePathJoin("bin", "player"),
    process.platform === "win32" ? "aira-music-player.exe" : "aira-music-player"
  );

  static agentBinaryPath = isDev
    ? this.appPathJoin(
        "../agent",
        process.platform === "win32" ? "aira-music-agent.exe" : "aira-music-agent"
      )
    : this.appResourcePathJoin(
        "bin",
        process.platform === "win32" ? "aira-music-agent.exe" : "aira-music-agent"
      );

  static agentDataDir = this.appUserDataJoin("agent-service");

  static uiNativeBinaryPath = isDev
    ? this.appPathJoin(
        "../ui-native/dist",
        process.platform === "win32" ? "aira-music-ui-native.exe" : "aira-music-ui-native"
      )
    : this.appResourcePathJoin(
        "bin",
        process.platform === "win32" ? "aira-music-ui-native.exe" : "aira-music-ui-native"
      );

  static uiNativeDataDir = this.appUserDataJoin("ui-native");

  static nativeTaskbarAddonPath = isDev
    ? this.appPathJoin("../native/index.node")
    : this.appResourcePathJoin("native", "index.node");

  static logDir = isDev
    ? MainPathResolver.appPathJoin("logs")
    : MainPathResolver.appUserDataJoin("logs");

  static packageType = this.appResourcePathJoin("package-type");
}
