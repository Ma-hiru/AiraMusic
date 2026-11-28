import { fileURLToPath } from "node:url";
import { copyFile } from "node:fs/promises";

const executable = process.platform === "win32" ? "player.exe" : "player";
const root = new URL("../", import.meta.url);

await copyFile(
  fileURLToPath(new URL(`target/release/${executable}`, root)),
  fileURLToPath(new URL(executable, root))
);
