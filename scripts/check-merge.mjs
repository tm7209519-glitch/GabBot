#!/usr/bin/env node
// After merging a release from upstream, run this before trusting the tree.
//
// Every entry below is something a merge silently dropped at least once: a line this fork adds that the release does
// not have, so git sees no conflict and simply keeps the release's copy. A missing line here is not a style problem —
// it removes a working feature (the phone tab vanishes, the desktop will not start, the stop button says delete).

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** @type {Array<[file: string, needle: string, what: string]>} */
const checks = [
  ["server/index.ts", "createAndroidRoutes(androidPhones)", "模拟机的路由没挂载，手机页签会整个消失"],
  ["server/index.ts", "physicalScreen.route", "真机镜像路由没挂载，真机画面出不来"],
  ["server/phone-wiring.ts", "PH_ANDROID_GESTURE_URL", "编舞通道的环境变量没了，助手会退回 adb shell input"],
  ["server/index.ts", "createPhoneLanes(", "手机接线没接上，模拟机和真机都不会工作"],
  ["server/android-instances.ts", "portFor", "模拟机回到用容器 IP 当序列号，WSL 网段一变就连不上"],
  ["server/container-computer.ts", "function dockerPath", "Windows 路径没转成 /mnt/c/，WSL 引擎会拒绝挂载"],
  ["server/container-computer.ts", '"exec", "-i"', "docker exec 少了 -i，输出永远是空的"],
  ["src/components/ComputerPanel.tsx", 'runVmAction("vm-stop")', "私有桌面的按钮变回了删除"],
  ["server/request-auth.ts", "physical-phones", "真机镜像的升级请求会被鉴权拒掉"],
  ["server/routes/table.ts", "physicalPhoneRoutes", "真机管理接口没进路由表"],
  ["server/team-map-surfaces.ts", "ownSurfaces", "团队地图看不到机器人的桌面/浏览器/手机"],
  ["server/team-map-surfaces.ts", "conversationMirror", "团队地图看不到机器人的会话缩略"],
  ["server/index.ts", "createTeamMapSurfaces(", "surface 模块没接上，团队地图只剩每台电脑一张卡"],
  ["server/routes/computers.ts", "ownSurfaces", "团队地图的 surface 契约没了"],
];

const missing = [];
for (const [file, needle, what] of checks) {
  let text;
  try {
    text = readFileSync(join(root, file), "utf8");
  } catch {
    missing.push(`${file} 读不到——文件被改名或删掉了（${what}）`);
    continue;
  }
  if (!text.includes(needle)) missing.push(`${file} 里找不到 ${JSON.stringify(needle)}——${what}`);
}

if (missing.length === 0) {
  console.log(`合并检查通过：${checks.length} 项本地改动都还在。`);
  process.exit(0);
}

console.error(`合并检查失败，${missing.length} 项本地改动丢了：\n`);
for (const line of missing) console.error(`  - ${line}`);
console.error("\n这些行在上游版本里不存在，所以合并时不会有冲突提示。逐条补回来，或从备份分支取。");
process.exit(1);
