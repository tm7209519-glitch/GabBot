#!/usr/bin/env node
// Turns a person's own touches into a phone's kinetic profile.
//
//   adb -s <SERIAL> shell getevent -lt /dev/input/eventN > human.log
//   node --experimental-strip-types scripts/calibrate-touch.ts human.log --model "Pixel 8"
//
// Writes server/physical/profiles/kinematics.<slug>.json. The file names which numbers came from the log and which are
// still priors, so nobody downstream mistakes one for the other.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fitKinematics, parseGetevent, profileFile } from "../server/physical/calibrate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const logPath = process.argv[2];
if (!logPath || logPath.startsWith("--")) {
  console.error("usage: calibrate-touch.ts <getevent.log> --model <phone model> [--out <file>]");
  process.exit(2);
}

const model = argument("model");
if (!model) {
  console.error("--model is required: the profile belongs to one phone model, not to phones in general");
  process.exit(2);
}

const text = readFileSync(logPath, "utf8");
const parsed = parseGetevent(text);
if (!parsed.segments.length) {
  console.error(`no touches found in ${logPath}: capture with \`adb shell getevent -lt /dev/input/eventN\` while touching the screen`);
  process.exit(1);
}

const fit = fitKinematics(parsed);
const slug = model.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "phone";
const out = argument("out") ?? join(repo, "server", "physical", "profiles", `kinematics.${slug}.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, profileFile(model, fit));

const swipes = parsed.segments.filter((segment) => segment.kind === "swipe").length;
const presses = parsed.segments.length - swipes;
console.log(`${model}: ${swipes} swipe(s), ${presses} press(es), ${parsed.frameHz} Hz, ${parsed.ignored} unrelated line(s)`);
console.log(`fitted: ${fit.fitted.length ? fit.fitted.join(", ") : "nothing — the log is too thin"}`);
for (const note of fit.notes) console.log(`  note: ${note}`);
console.log(`written: ${out}`);
