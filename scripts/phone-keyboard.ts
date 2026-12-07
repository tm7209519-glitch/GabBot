// Giving a phone an input method that takes text from a computer.
//
// Android's `input text` carries ASCII only, so a Chinese body cannot reach any field through it; ADBKeyboard is the
// input method the automation world settled on for this, and it types whatever arrives on a broadcast. This script
// installs it, enables it and selects it, so the lane's text step has something that works on every phone.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { DATA_DIR } from "../server/config.ts";
import { resolveAdbPath } from "../server/drivers/phone-proxy.ts";

const APK_URL = "https://github.com/senzhk/ADBKeyBoard/releases/download/v2.5-dev/keyboardservice-debug.apk";
const APK_SHA256 = "41a8a0996d7397a2390d1ca16a75cb66c4a7bdaa89cf4e63600a4d3fb346fbbb";
const IME = "com.android.adbkeyboard/.AdbIME";

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};

const serial = arg("serial");
if (!serial) {
  console.log("usage: node scripts/phone-keyboard.ts --serial <serial> [--apk <path>]");
  process.exit(2);
}
const adbPath = resolveAdbPath();
if (!adbPath) {
  console.error("Android platform tools are not available on this computer.");
  process.exit(1);
}
const adb = (args: string[]) => execFileSync(adbPath, ["-s", serial, ...args], { encoding: "utf8", maxBuffer: 1 << 26, timeout: 120_000 });
const tryAdb = (args: string[]) => {
  try {
    return { ok: true, said: adb(args) };
  } catch (error) {
    const said = (error as { stderr?: string; message?: string }).stderr ?? (error as Error).message;
    return { ok: false, said: String(said) };
  }
};

/** The air-gapped half: the file is cached once, and every phone after that is installed from the same bytes. */
const apkPath = (() => {
  const given = arg("apk");
  if (given) return given;
  const cached = join(DATA_DIR, "tools", "keyboardservice-debug.apk");
  mkdirSync(join(DATA_DIR, "tools"), { recursive: true });
  if (!existsSync(cached)) {
    console.error(`No keyboard APK cached yet. Download ${APK_URL}\nto ${cached} (sha256 ${APK_SHA256}), then run this again.`);
    process.exit(1);
  }
  const hash = createHash("sha256").update(readFileSync(cached)).digest("hex");
  if (hash !== APK_SHA256) {
    console.error(`The cached APK is not the one this script expects.\n  file: ${hash}\n  want: ${APK_SHA256}`);
    process.exit(1);
  }
  return cached;
})();

const install = tryAdb(["install", "-r", apkPath]);
if (!install.ok) {
  if (install.said.includes("INSTALL_FAILED_USER_RESTRICTED")) {
    console.error(
      [
        "The phone refuses installs over USB. On this phone (MIUI/HyperOS):",
        "  1. Settings → 更多设置 → 开发者选项",
        "  2. Turn on 「USB 安装」 (install apps over USB) — and 「USB 调试（安全设置）」 if it is offered",
        "  3. Accept the prompt that appears on the phone when this runs again",
        "Nothing else here can lift that switch: it is the phone owner's own consent.",
      ].join("\n"),
    );
    process.exit(3);
  }
  console.error(install.said);
  process.exit(1);
}

const enabled = tryAdb(["shell", "ime", "enable", IME]);
if (!enabled.ok) {
  console.error(`Could not enable ${IME}: ${enabled.said}`);
  process.exit(1);
}
const selected = tryAdb(["shell", "ime", "set", IME]);
if (!selected.ok) {
  console.error(`Could not select ${IME}: ${selected.said}`);
  process.exit(1);
}

const list = tryAdb(["shell", "ime", "list", "-s"]);
console.log(`input method selected: ${list.said.trim()}`);
console.log("ADBKeyboard is ready: text sent as ADB_INPUT_B64 now reaches any field, Chinese included.");
