// Turning a measured point into a picture this computer can find again.
//
// The panel teaches a control by tapping the mirror; a script or a person who already knows where the control is can
// take the same picture here. Either way the sheet ends up with a crop, which is the half that survives a new phone.
import { join } from "node:path";

import { DATA_DIR } from "../server/config.ts";
import { resolveAdbPath, runAdb } from "../server/drivers/phone-proxy.ts";
import { findOperation, OPERATIONS } from "../server/physical/operations/index.ts";
import { learnCrop } from "../server/physical/flows/picker.ts";
import { flowPoints } from "../server/physical/flows/schema.ts";
import { createSheets, sheetKeyFor } from "../server/physical/flows/sheets.ts";

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};

const usage = `usage: node scripts/flows-crop.ts --flow <id> --serial <serial> --app <package> --point <name> --x <n> --y <n>
       [--expect <activity suffix>] [--version 8.0.80] [--model 22122RK93C] [--width 1080] [--height 2400]
       [--dpi 420] [--locale zh-CN]

Takes a screenshot of the phone and saves the crop around the point as the control's picture, so every later run finds
it wherever that control sits — on this phone, and on the next one. --expect refuses to take the picture on any other
screen, which is the mistake that teaches a wrong control: a tap that never opened the page still leaves a crop behind.`;

const flowId = arg("flow");
const serial = arg("serial");
const app = arg("app");
const point = arg("point");
const x = Number(arg("x"));
const y = Number(arg("y"));

if (!flowId || !serial || !app || !point || !Number.isFinite(x) || !Number.isFinite(y)) {
  console.log(usage);
  process.exit(2);
}

const adbPath = resolveAdbPath();
if (!adbPath) {
  console.error("Android platform tools are not available on this computer.");
  process.exit(1);
}

const adb = (args: string[]) => runAdb(args);

const expected = arg("expect");
if (expected) {
  const top = await adb(["-s", serial, "shell", "dumpsys", "activity", "activities"])
    .then((out) => /topResumedActivity=ActivityRecord\{\S+\s+\S+\s+([\w.]+)\/([\w.$]+)/.exec(out.toString("utf8"))?.[2] ?? "")
    .catch(() => "");
  if (!top.includes(expected)) {
    console.error(`The phone is on ${top || "an unknown screen"}, not ${expected}: nothing was saved. Open the screen first.`);
    process.exit(1);
  }
}

const [version, model, size, dpi, locale] = await Promise.all([
  adb(["-s", serial, "shell", "dumpsys", "package", app]).then((out) => /versionName=(\S+)/.exec(out.toString("utf8"))?.[1]).catch(() => undefined),
  adb(["-s", serial, "shell", "getprop", "ro.product.model"]).then((out) => out.toString("utf8").trim()).catch(() => undefined),
  adb(["-s", serial, "shell", "wm", "size"]).then((out) => /(\d+)x(\d+)/.exec(out.toString("utf8"))).catch(() => null),
  adb(["-s", serial, "shell", "wm", "density"]).then((out) => Number(/(\d+)/.exec(out.toString("utf8"))?.[1] ?? 0) || undefined).catch(() => undefined),
  adb(["-s", serial, "shell", "getprop", "persist.sys.locale"]).then((out) => out.toString("utf8").trim() || undefined).catch(() => undefined),
]);

const sheet = sheetKeyFor({
  app,
  ...(arg("version") ?? version ? { appVersion: arg("version") ?? version } : {}),
  ...(arg("model") ?? model ? { model: arg("model") ?? model } : {}),
  ...(arg("width") && arg("height")
    ? { size: [Number(arg("width")), Number(arg("height"))] as [number, number] }
    : size
      ? { size: [Number(size[1]), Number(size[2])] as [number, number] }
      : {}),
  ...(arg("dpi") ? { dpi: Number(arg("dpi")) } : dpi ? { dpi } : {}),
  ...(arg("locale") ? { locale: arg("locale") } : locale ? { locale } : {}),
});

const sheets = createSheets({ dir: join(DATA_DIR, "physical", "flows", "sheets") });
const operation = findOperation(flowId);
if (!operation) {
  console.error(`No phone operation called ${flowId}. This build defines: ${OPERATIONS.map((one) => one.id).join(", ")}`);
  process.exit(1);
}
if (!flowPoints(operation as never).includes(point)) {
  console.error(`${flowId} has no control called ${point}. It uses: ${flowPoints(operation as never).join(", ")}`);
  process.exit(1);
}

const screen = await adb(["-s", serial, "exec-out", "screencap", "-p"]);
const half = Number(arg("half") ?? 0);
const outcome = learnCrop({
  sheets,
  sheet,
  name: point,
  point: [x, y],
  screenPng: screen,
  ...(half > 0 ? { half } : {}),
  templatesDir: join(DATA_DIR, "physical", "flows", "templates"),
});
if (!outcome.saved) {
  console.error(`Could not save a crop for ${point}.`);
  process.exit(1);
}
console.log(`${flowId}: ${point} at ${x},${y} is now the picture ${outcome.saved}.png (${sheet})`);
if (outcome.warning) {
  console.error(`not usable yet: ${outcome.warning}`);
  process.exit(3);
}
process.exit(0);
