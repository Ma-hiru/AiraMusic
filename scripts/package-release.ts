/**
 * 为 GitHub Release 打包当前平台的安装包及适用的更新清单
 * 每个目标单独构建，输出到 `dist/release/<target>/`
 * GitHub Actions 把发布附件复制到 `dist/release-assets/`，供 Release 上传
 */
import { join } from "node:path";
import { constants } from "node:fs";
import { build, Platform } from "electron-builder";
import { rm, mkdir, readdir, copyFile, readFile, writeFile } from "node:fs/promises";

// 校验架构
const { arch, platform } = process;
const expectedArch = process.argv[2] ?? process.env["AIRA_RELEASE_ARCH"] ?? arch;
const debug = process.env["AIRA_RELEASE_DEBUG"] === "1";
const isGithubCI = process.env["GITHUB_ACTIONS"] === "true";
if (arch !== expectedArch || (arch !== "x64" && arch !== "arm64")) {
  throw new Error(`Expected x64 or arm64 build architecture ${expectedArch}, got ${arch}`);
}

// 校验 tag
if (process.env["GITHUB_REF_TYPE"] === "tag") {
  const tag = process.env["GITHUB_REF_NAME"];
  const { version } = JSON.parse(await readFile("packages/app/package.json", "utf8")) as {
    version: string;
  };
  if (tag !== `v${version}`) {
    throw new Error(`Release tag ${tag} does not match app version ${version}`);
  }
}

// 准备输出文件夹
const assetsDir = "dist/release-assets";
if (isGithubCI) {
  await rm(assetsDir, { recursive: true, force: true });
  await mkdir(assetsDir, { recursive: true });
}

async function pack(props: {
  // 构建目标
  target: string;
  // 期望 electron-builder 生成的文件扩展名列表
  expectedExtensions: readonly string[];
  // 期望 electron-builder 生成的清单文件名。跳过清单校验时传空字符串。
  expectedManifest: string;
  // 更新渠道名称
  // Windows 比较特殊，历史原因，不会自动添加平台后缀
  channel: string;
}) {
  const { target, channel, expectedManifest, expectedExtensions } = props;
  const output = join("dist", "release", target);

  console.log(`=== PACKING TARGET: ${target} ===`);
  console.log(`=== CHANNEL: ${channel} ===`);
  console.log(`=== EXPECTED MANIFEST: ${expectedManifest} ===`);
  console.log(`=== EXPECTED EXTENSIONS: ${expectedExtensions.join(", ")} ===`);

  await rm(output, { recursive: true, force: true });
  await build({
    targets: Platform.current().createTarget(target),
    publish: "never",
    config: {
      directories: { output },
      publish: { provider: "github", owner: "Ma-hiru", repo: "AiraMusic", channel },
      afterPack: ({ packager, appOutDir }) =>
        writeFile(join(packager.getResourcesDir(appOutDir), "package-type"), target.toLowerCase())
    }
  });

  // builder 已把清单写入输出目录
  // 只收集顶层文件，并去掉构建诊断文件
  const entries = await readdir(output, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map(({ name }) => name)
    .filter((name) => name !== "builder-debug.yml" && name !== "builder-effective-config.yaml");

  for (const extension of expectedExtensions) {
    if (!files.some((name) => name.endsWith(extension))) {
      throw new Error(`Missing ${extension} in ${output}`);
    }
  }

  if (expectedManifest && !files.includes(expectedManifest)) {
    throw new Error(`Missing ${expectedManifest} in ${output}`);
  }

  if (isGithubCI) {
    for (const file of files) {
      await copyFile(join(output, file), join(assetsDir, file), constants.COPYFILE_EXCL);
    }
  }

  console.log(`=== PACKING FOR ${target} DONE ===`);
}

async function main() {
  const now = performance.now();
  console.log(`=== PACKING FOR ${platform} ===`);

  switch (platform) {
    case "win32": {
      const nsisChannel = `latest-win-${arch}`;
      await pack({
        target: "nsis",
        channel: nsisChannel,
        expectedExtensions: [".exe", ".exe.blockmap"],
        expectedManifest: `${nsisChannel}.yml`
      });
      if (debug) break;
      const msiChannel = `latest-win-msi-${arch}`;
      await pack({
        target: "msi",
        channel: msiChannel,
        expectedExtensions: [".msi"],
        expectedManifest: ""
      });
      break;
    }
    case "linux": {
      const archSuffix = arch === "x64" ? "" : `-${arch}`;
      await pack({
        target: "deb",
        channel: "latest-deb",
        expectedExtensions: [".deb"],
        expectedManifest: `latest-deb-linux${archSuffix}.yml`
      });
      if (debug) break;
      await pack({
        target: "AppImage",
        channel: "latest",
        expectedExtensions: [".AppImage"],
        expectedManifest: `latest-linux${archSuffix}.yml`
      });
      await pack({
        target: "rpm",
        channel: "latest-rpm",
        expectedExtensions: [".rpm"],
        expectedManifest: `latest-rpm-linux${archSuffix}.yml`
      });
      await pack({
        target: "tar.gz",
        channel: "latest-tar-gz",
        expectedExtensions: [".tar.gz"],
        expectedManifest: ""
      });
      break;
    }
    case "darwin": {
      const dmgChannel = `latest-dmg-${arch}`;
      await pack({
        target: "dmg",
        channel: dmgChannel,
        expectedExtensions: [".dmg", ".dmg.blockmap"],
        expectedManifest: `${dmgChannel}-mac.yml`
      });
      if (debug) break;
      const zipChannel = `latest-zip-${arch}`;
      await pack({
        target: "zip",
        channel: zipChannel,
        expectedExtensions: [".zip", ".zip.blockmap"],
        expectedManifest: `${zipChannel}-mac.yml`
      });
      break;
    }
    default:
      throw new Error(`Unsupported release platform ${platform}`);
  }

  const total_seconds = Math.round((performance.now() - now) / 1000);
  const minutes = Math.floor(total_seconds / 60);
  const seconds = total_seconds % 60;
  console.log(`=== PACKING FOR ${platform} DONE in ${minutes}m ${seconds}s ===`);
}

await main();
