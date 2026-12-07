// Teaching a control by pointing at it, so the lesson survives a different phone.
//
// The tap gives the number, but a number is only where the control sat on that one screen. The crop taken around it is
// the durable half: the same picture is found again at any panel size, which is what lets an operation learned on one
// phone run on the next one.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { decodePng } from "../detect/png.ts";
import { toGray } from "../detect/template.ts";
import { cropAround, encodePng } from "./png-encode.ts";
import { countMatches } from "./locate.ts";
import type { Sheets } from "./sheets.ts";
import { sheetFileName } from "./sheets.ts";

/** The name a crop is stored under, relative to the templates directory: one folder per bucket, one file per control. */
export function templateName(sheet: string, point: string): string {
  return `${sheetFileName(sheet).slice(0, -5)}/${point}`;
}

/**
 * Saves the picture around `point` and records it with the point.
 *
 * The default reach is a tenth of the panel's width — big enough to hold the label beside an icon, which is what tells
 * one list row from the next. A control whose surroundings repeat (a button inside a row of look-alike bubbles) asks for
 * `half` instead, so the picture is of the control itself.
 */
export function learnCrop({
  sheets,
  sheet,
  name,
  point,
  screenPng,
  templatesDir,
  half: reach,
}: {
  sheets: Sheets;
  sheet: string;
  name: string;
  point: [number, number];
  screenPng: Buffer;
  templatesDir: string;
  half?: number;
}): { saved?: string; warning?: string } {
  let crop: Buffer;
  let screenWidth: number;
  try {
    const screen = decodePng(screenPng);
    screenWidth = screen.width;
    // A tenth of the width: wide enough to hold the label beside an icon, which is what tells one row from the next.
    const half = reach ?? Math.max(48, Math.round(screen.width / 10));
    crop = encodePng(cropAround(screen, point, half));
  } catch {
    // A phone whose screenshot this build cannot read still keeps the number; the crop is what makes it portable.
    return {};
  }
  const stored = templateName(sheet, name);
  try {
    mkdirSync(join(templatesDir, sheetFileName(sheet).slice(0, -5)), { recursive: true });
    writeFileSync(join(templatesDir, `${stored}.png`), crop, { mode: 0o600 });
  } catch {
    return {};
  }
  sheets.learn(sheet, { [name]: point }, { [name]: stored });
  void screenWidth;
  // A picture that matches somewhere else too is not an anchor: WeChat's outgoing bubbles are the same green as its
  // send button. The point is still saved, but the warning says the control is not distinguishable yet.
  const checked = uniqueWarning(screenPng, crop);
  return { saved: stored, ...(checked?.warning ? { warning: checked.warning } : {}) };
}

/** Whether this crop matches more than one place on the screen it was taken from. */
function uniqueWarning(screenPng: Buffer, crop: Buffer): { warning?: string } | undefined {
  try {
    const screen = toGray(decodePng(screenPng));
    const needle = toGray(decodePng(crop));
    const seen = countMatches(screen, needle, 0.8);
    if (seen.count <= 1) return undefined;
    return { warning: `this picture matches ${seen.count} places on this screen, so it cannot pick one control: take a wider crop, or teach a neighbouring label with it` };
  } catch {
    return undefined;
  }
}
