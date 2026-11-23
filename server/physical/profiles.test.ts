import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { listProfiles, loadProfile, ProfileError, profilePath, saveProfile } from "./profiles.ts";

const made: string[] = [];

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-profiles-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PROFILE = {
  package: "com.example.target",
  fingerprint: [{ name: "feed", box: { x: 0, y: 0, w: 1_080, h: 1_200 } }],
  widgets: { like_button: { x: 980, y: 1_100, w: 60, h: 60 } },
};

describe("profiles", () => {
  it("round-trips a profile a person confirmed once", () => {
    const dir = workspace();
    const file = saveProfile(dir, PROFILE);

    expect(file).toBe(join(dir, "com.example.target.json"));
    expect(loadProfile(dir, "com.example.target")).toEqual(PROFILE);
    expect(listProfiles(dir)).toEqual(["com.example.target"]);
  });

  it("says an app has no profile rather than inventing one", () => {
    expect(loadProfile(workspace(), "com.example.other")).toBeNull();
    expect(listProfiles(join(workspace(), "nothing-here"))).toEqual([]);
  });

  it("refuses a profile it cannot trust, and names what is wrong", () => {
    const dir = workspace();
    writeFileSync(join(dir, "com.example.target.json"), JSON.stringify({ package: "com.example.target", widgets: { like: { x: 1 } } }));
    expect(() => loadProfile(dir, "com.example.target")).toThrow(ProfileError);

    writeFileSync(join(dir, "com.example.target.json"), "{ not json");
    expect(() => loadProfile(dir, "com.example.target")).toThrow(/not valid JSON/);
  });

  it("keeps a package name out of the path it becomes", () => {
    const dir = workspace();
    expect(() => profilePath(dir, "../../etc/passwd")).toThrow(ProfileError);
    expect(() => profilePath(dir, "no-dots")).toThrow(ProfileError);
    expect(profilePath(dir, "com.example.target")).toBe(join(dir, "com.example.target.json"));
  });

  it("writes what it validated, so a hand-edited file cannot smuggle extra fields in", () => {
    const dir = workspace();
    const file = saveProfile(dir, { ...PROFILE, extra: "ignored" } as never);
    expect(JSON.parse(readFileSync(file, "utf8"))).not.toHaveProperty("extra");
  });

  it("creates the folder it needs", () => {
    const dir = join(workspace(), "nested", "profiles");
    expect(() => saveProfile(dir, PROFILE)).not.toThrow();
    expect(loadProfile(dir, "com.example.target")).toEqual(PROFILE);
  });
});
