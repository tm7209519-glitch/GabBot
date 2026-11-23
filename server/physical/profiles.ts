// App profiles: where the controls are on one screen of one app, and how to tell that screen apart from a lookalike.
//
// `verifyScreen` refuses to act on a screen it does not recognise, and `planSession` taps controls by name, so both
// need this file to exist. It is the cheapest rung of the perception ladder (L0): no screenshot, no model, just what a
// person confirmed once.
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "../atomic.ts";
import type { AppProfile } from "./scenario.ts";

const box = z.object({
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});

const profileSchema = z.object({
  package: z.string().min(1),
  fingerprint: z.array(z.object({ name: z.string().min(1), box })).default([]),
  widgets: z.record(z.string().min(1), box).default({}),
});

const FILE = /^([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)\.json$/;

export class ProfileError extends Error {}

/** The file a package's profile lives in. A package name reaches a path only after it matches this shape. */
export function profilePath(dir: string, packageName: string): string {
  if (!FILE.test(`${packageName}.json`)) throw new ProfileError("That is not an app package name");
  return join(dir, `${packageName}.json`);
}

/** The profile, or null when this app has none yet — the caller then has to ask a person where things are. */
export function loadProfile(dir: string, packageName: string): AppProfile | null {
  let text: string;
  try {
    text = readFileSync(profilePath(dir, packageName), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProfileError(`The profile for ${packageName} is not valid JSON`);
  }
  const result = profileSchema.safeParse(parsed);
  if (!result.success) throw new ProfileError(`The profile for ${packageName} is not usable: ${result.error.issues[0]?.message ?? "bad shape"}`);
  return result.data;
}

export function saveProfile(dir: string, profile: AppProfile): string {
  const file = profilePath(dir, profile.package);
  const checked = profileSchema.parse(profile);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify(checked, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** The packages this computer has a profile for, so the panel can say which apps are ready. */
export function listProfiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .map((name) => FILE.exec(name)?.[1])
      .filter((name): name is string => Boolean(name))
      .sort();
  } catch {
    return [];
  }
}
