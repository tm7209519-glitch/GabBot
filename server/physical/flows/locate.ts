// Finding a control on a screen this lane cannot read.
//
// Apps that hide their accessibility tree leave pixels as the only common language, and pixels are the same on any
// phone once they are compared at the same size. So a control is learned as a small crop of the screen plus where it
// sat, and every later run finds that crop again — scaled to this phone's width, searched around the remembered
// relative position. The absolute number recorded with it is only the fallback for a control nobody has a crop for.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { decodePng } from "../detect/png.ts";
import { findTemplate, toGray, type Gray } from "../detect/template.ts";
import type { Sheets } from "./sheets.ts";

export type LearnedPoint = {
  /** Where the control was when it was learned, in that phone's own pixels. */
  point: [number, number];
  /** The bucket the point came from: its name carries the panel size the point was measured on. */
  sheet: string;
  /** The crop of the control, relative to the templates directory, when one was taken. */
  template?: string;
  hits: number;
};

export type Located = {
  point: [number, number];
  /** How it was found: a crop matched on this screen, or the recorded number standing in for it. */
  how: "template" | "learned";
  score?: number;
};

/** The panel a bucket was recorded on, read off its key: `<app>@<version>|<model>|<w>x<h>|<dpi>|<locale>`. */
export function panelOfSheet(key: string): [number, number] | undefined {
  const size = /\|(\d{2,5})x(\d{2,5})\|/.exec(key);
  if (!size) return undefined;
  return [Number(size[1]), Number(size[2])];
}

/**
 * The point to use for a control on this phone.
 *
 * An exact bucket wins. When this phone has never learned the control, another phone's bucket stands in, scaled by
 * the two panels — which is what makes one learned operation work on the next phone without teaching it again.
 */
export function choosePoint(
  sheets: Sheets,
  app: string,
  name: string,
  version?: string,
  preferSheet?: string,
): LearnedPoint | undefined {
  // The bucket file is named after its key with punctuation folded away, so the key to match on is the one inside it.
  const buckets = sheets.keys().map((file) => sheets.read(file)).filter((sheet) => sheet.key.startsWith(`${app}@`));
  const score = (bucket: { key: string; at: Record<string, { template?: string; hits: number }> }): number => {
    const one = bucket.at[name];
    if (!one) return -1;
    const exact = preferSheet !== undefined && bucket.key === preferSheet;
    const sameVersion = version ? bucket.key.startsWith(`${app}@${version}|`) : true;
    // This phone's own bucket first: its number is exact here. Another phone's follows, and its crop is what keeps a
    // control found when the layout moved — a bare number from another panel would mean nothing on this one.
    return (exact ? 5_000 : 0) + (sameVersion ? 1_000 : 0) + (one.template ? 500 : 0) + one.hits;
  };
  let best: { key: string; score: number } | undefined;
  for (const bucket of buckets) {
    const value = score(bucket);
    if (value < 0) continue;
    if (!best || value > best.score) best = { key: bucket.key, score: value };
  }
  if (!best) return undefined;
  const one = sheets.read(best.key).at[name];
  if (!one) return undefined;
  return {
    point: one.point,
    sheet: best.key,
    ...(one.template ? { template: one.template } : {}),
    hits: one.hits,
  };
}

/** The crop scaled to another width, so the same learned picture matches on a phone with a different panel. */
export function scaleGray(image: Gray, factor: number): Gray {
  const width = Math.max(4, Math.round(image.width * factor));
  const height = Math.max(4, Math.round(image.height * factor));
  const data = new Uint8Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const sourceRow = Math.min(image.height - 1, Math.round(row / factor));
    for (let column = 0; column < width; column += 1) {
      const sourceColumn = Math.min(image.width - 1, Math.round(column / factor));
      data[row * width + column] = image.data[sourceRow * image.width + sourceColumn] ?? 0;
    }
  }
  return { width, height, data };
}

const MATCH_SCORE = 0.9;
const MATCH_SCORE_ANYWHERE = 0.95;


/**
 * How many places on this screen the crop matches.
 *
 * A picture that matches twice is not an anchor: WeChat's outgoing bubbles are the same green as its send button, and a
 * crop of one would happily press the other. Learning refuses such a picture rather than writing a control that works
 * *usually*.
 */
export function countMatches(screen: Gray, needle: Gray, minScore = MATCH_SCORE): { count: number; first?: [number, number] } {
  const first = findTemplate(screen, needle, { step: 4, minScore });
  if (!first) return { count: 0 };
  // Everything the first match does not cover, split into the strips it can be in: below it, and beside it on its own
  // row. Three more searches answer "is this picture unique here" without a second matcher.
  const beneath = { x: 0, y: first.y + needle.height, w: screen.width, h: screen.height - (first.y + needle.height) };
  const right = { x: first.x + needle.width, y: first.y, w: screen.width - (first.x + needle.width), h: needle.height };
  const left = { x: 0, y: first.y, w: first.x, h: needle.height };
  let count = 1;
  for (const region of [beneath, right, left]) {
    if (region.w < needle.width || region.h < needle.height) continue;
    if (findTemplate(screen, needle, { step: 4, minScore, region })) count += 1;
  }
  return { count, first: [first.x + needle.width / 2, first.y + needle.height / 2].map(Math.round) as [number, number] };
}

export type LocateRequest = {
  /** Where this control is known from; absent means nothing has been learned about it. */
  learned: LearnedPoint | undefined;
  /** The phone's screen now. */
  screen: Gray;
  templatesDir: string;
  /** Seconds a match may take; the whole area is searched when the remembered position is missing. */
  step?: number;
};

/**
 * The control's position on the screen given to it.
 *
 * Nothing here guesses from the recorded number when a crop exists: a crop that no longer matches means the screen
 * changed, and reporting that is more useful than pressing whatever happens to be at the old coordinates.
 *
 * The search is bounded around the remembered relative position. A control sits in the same part of a screen from phone
 * to phone, and comparing every crop against every position of a 1080-wide screenshot would cost seconds per press.
 */
export function locate({ learned, screen, templatesDir, step }: LocateRequest): Located | undefined {
  if (!learned) return undefined;
  const from = panelOfSheet(learned.sheet);
  // A picture is compared only against a screen of the panel size it was taken on. Another panel renders the same
  // control with different pixels, and a resampled comparison scores close enough to a look-alike row to be worthless;
  // the recorded position, scaled by the two panels, is the honest answer there — and one tap on that phone makes it
  // exact.
  const samePanel = from === undefined || Math.abs(from[0] - screen.width) <= 2;
  if (!learned.template || !samePanel) {
    if (!from || from[0] <= 0) return { point: learned.point, how: "learned" };
    return {
      point: [Math.round((learned.point[0] * screen.width) / from[0]), Math.round((learned.point[1] * screen.height) / from[1])],
      how: "learned",
    };
  }

  let needle: Gray;
  try {
    needle = toGray(decodePng(readFileSync(join(templatesDir, `${learned.template}.png`))));
  } catch {
    return { point: learned.point, how: "learned" };
  }
  if (needle.width >= screen.width || needle.height >= screen.height) return undefined;
  const marginX = Math.max(80, Math.round(screen.width * 0.14));
  const marginY = Math.max(80, Math.round(screen.height * 0.14));
  // The window is clamped into the screen and every pixel is checked while it is small: a coarse stride over a handful
  // of pixels can step over the one place the picture matches, which is how a control "was not on this screen".
  const left = Math.max(0, Math.round(learned.point[0]) - marginX);
  const top = Math.max(0, Math.round(learned.point[1]) - marginY);
  const region = {
    x: left,
    y: top,
    w: Math.min(screen.width - left, needle.width + marginX * 2),
    h: Math.min(screen.height - top, needle.height + marginY * 2),
  };
  const near = region.w * region.h <= 400_000 ? 1 : step ?? 2;
  const back = (match: { x: number; y: number; score: number }): Located => ({
    point: [Math.round(match.x + needle.width / 2), Math.round(match.y + needle.height / 2)],
    how: "template",
    score: match.score,
  });
  const found = findTemplate(screen, needle, { step: near, minScore: MATCH_SCORE, region });
  if (found) return back(found);
  // A control can move by a third of the screen — WeChat's input bar climbs when the keyboard opens — so a miss in the
  // remembered area is not the end: look once over the whole screen, coarsely, with a bar a coarse sweep can clear.
  const anywhere = findTemplate(screen, needle, { step: 4, minScore: MATCH_SCORE_ANYWHERE });
  return anywhere ? back(anywhere) : undefined;
}
