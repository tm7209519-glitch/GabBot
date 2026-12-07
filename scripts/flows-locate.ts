// Which of a flow's controls does this screen already show?
//
// The dry run answers it inside a run; this answers it from a shell, one line per control, which is what an authoring
// pass needs: a picture that finds its control here is ready, and one that does not is either for another screen or
// stale. Nothing is pressed.
import { join } from "node:path";

import { DATA_DIR } from "../server/config.ts";
import { resolveAdbPath, runAdb } from "../server/drivers/phone-proxy.ts";
import { decodePng } from "../server/physical/detect/png.ts";
import { toGray } from "../server/physical/detect/template.ts";
import { findOperation, OPERATIONS, packageOf } from "../server/physical/operations/index.ts";
import { choosePoint, locate } from "../server/physical/flows/locate.ts";
import { createSheets, sheetKeyFor } from "../server/physical/flows/sheets.ts";

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};

const flowId = arg("flow");
const serial = arg("serial");
if (!flowId || !serial) {
  console.log("usage: node scripts/flows-locate.ts --flow <id> --serial <serial> [--app <package>]");
  process.exit(2);
}
const adbPath = resolveAdbPath();
if (!adbPath) {
  console.error("Android platform tools are not available on this computer.");
  process.exit(1);
}
const adb = (args: string[]) => runAdb(args);

const templatesDir = join(DATA_DIR, "physical", "flows", "templates");
const sheets = createSheets({ dir: join(DATA_DIR, "physical", "flows", "sheets") });
const operation = findOperation(flowId);
if (!operation) {
  console.error(`No phone operation called ${flowId}. This build defines: ${OPERATIONS.map((one) => one.id).join(", ")}`);
  process.exit(1);
}

const app = arg("app") ?? packageOf(operation);
const [version, model, size, dpi, locale] = await Promise.all([
  adb(["-s", serial, "shell", "dumpsys", "package", app]).then((out) => /versionName=(\S+)/.exec(out.toString("utf8"))?.[1]).catch(() => undefined),
  adb(["-s", serial, "shell", "getprop", "ro.product.model"]).then((out) => out.toString("utf8").trim()).catch(() => undefined),
  adb(["-s", serial, "shell", "wm", "size"]).then((out) => /(\d+)x(\d+)/.exec(out.toString("utf8"))).catch(() => null),
  adb(["-s", serial, "shell", "wm", "density"]).then((out) => Number(/(\d+)/.exec(out.toString("utf8"))?.[1] ?? 0) || undefined).catch(() => undefined),
  adb(["-s", serial, "shell", "getprop", "persist.sys.locale"]).then((out) => out.toString("utf8").trim() || undefined).catch(() => undefined),
]);
const sheet = sheetKeyFor({
  app,
  ...(version ? { appVersion: version } : {}),
  ...(model ? { model } : {}),
  ...(size ? { size: [Number(size[1]), Number(size[2])] as [number, number] } : {}),
  ...(dpi ? { dpi } : {}),
  ...(locale ? { locale } : {}),
});

const png = await adb(["-s", serial, "exec-out", "screencap", "-p"]);
const screen = toGray(decodePng(png));
console.log(`screen: ${screen.width}x${screen.height}  bucket: ${sheet}`);

for (const name of Object.keys(sheets.read(sheet).at)) {
  const learned = choosePoint(sheets, app, name, version, sheet);
  const found = learned ? locate({ learned, screen, templatesDir }) : undefined;
  if (!learned) {
    console.log(`${name.padEnd(24)} no position learned`);
    continue;
  }
  if (!found) {
    console.log(`${name.padEnd(24)} not on this screen`);
    continue;
  }
  const how = found.how === "template" ? `picture at ${found.point.join(",")} score ${(found.score ?? 0).toFixed(2)}` : `recorded number ${found.point.join(",")}`;
  console.log(`${name.padEnd(24)} ${how}`);
}
