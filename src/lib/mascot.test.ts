import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { t } from "./i18n";
import {
  CHROME_GRADIENT,
  colorSwatch,
  MAUS_COLOR_LABEL,
  MAUS_COLOR_NAMES,
  MAUS_COLORS,
  MASCOT_TEXTURES,
  mascotFallbackState,
  mascotTextureFor,
  stateForBot,
} from "./mascot";

describe("stateForBot", () => {
  it("still alerts on a failed tool call when a digest receipt follows it", () => {
    expect(stateForBot({
      name: "Atlas",
      messages: [
        { kind: "activity", tool: { ok: false } },
        { kind: "digest" },
      ],
    })).toBe("alerting");
  });

  it("keeps reading a pending card as curious behind a receipt", () => {
    expect(stateForBot({ name: "Atlas", messages: [{ kind: "options" }, { kind: "digest" }] })).toBe("curious");
  });

  it("still alerts on a failed tool call when a live call's record follows it", () => {
    expect(stateForBot({
      name: "Atlas",
      messages: [
        { kind: "activity", tool: { ok: false } },
        { kind: "call" },
      ],
    })).toBe("alerting");
    expect(stateForBot({
      name: "Atlas",
      messages: [
        { kind: "activity", tool: { ok: false } },
        { kind: "digest" },
        { kind: "call" },
      ],
    })).toBe("alerting");
  });

  it("keeps reading a pending card as curious behind a live call's record", () => {
    expect(stateForBot({ name: "Atlas", messages: [{ kind: "options" }, { kind: "call" }] })).toBe("curious");
  });

  it("varies the resting expression of bots that describe no job at all", () => {
    // 默认新建的助手 title/description 都是空的，关键词表对它们一律返回 idle ——
    // 一排头像表情完全一样，就只剩颜色能区分。常态表情是这条回退路径。
    const names = ["Pearl", "Taffy", "Sunny", "MausBot", "Atlas", "Juniper"];
    const states = names.map((name) => stateForBot({ name, messages: [] }));
    expect(new Set(states).size).toBeGreaterThan(1);
    // 默认头像不该一上来就像在生气或害怕。
    for (const state of states) expect(["angry", "scared", "sad", "confused"]).not.toContain(state);
  });

  it("still lets a pinned expression win over the resting expression", () => {
    expect(stateForBot({ name: "Pearl", mascotExpression: "proud", messages: [] })).toBe("proud");
  });

  it("gives the same bot the same resting expression every time", () => {
    expect(mascotFallbackState("Pearl")).toBe(mascotFallbackState("Pearl"));
  });
});

describe("mascotTextureFor", () => {
  it("derives a stable, catalog-backed texture from a bot's own attributes", () => {
    expect(MASCOT_TEXTURES).toContain(mascotTextureFor("Atlas", "blue"));
    // 同一个助手每次都要拿同一条纹理，否则重启后头像会变样。
    expect(mascotTextureFor("Atlas", "blue")).toBe(mascotTextureFor("Atlas", "blue"));
    // 换了颜色是另一只助手，可以换纹理。
    expect(mascotTextureFor("Atlas", "blue")).not.toBe(mascotTextureFor("Atlas", "red"));
  });

  it("spreads a crowd of bots across most of the catalog", () => {
    // 取模在短名字上很容易聚簇；这条断言就是防止哈希退化成只往两三个桶里放。
    const names = [
      "Aurora", "Bolt", "Cedar", "Delta", "Echo", "Flux", "Gizmo", "Hazel",
      "Iris", "Juno", "Kite", "Lumen", "Milo", "Nova", "Onyx", "Pixel",
      "Quill", "Rune", "Sage", "Tide", "Umber", "Vex", "Wren", "Zephyr",
    ];
    const used = new Set(names.map((name) => mascotTextureFor(name, "blue")));
    expect(used.size).toBeGreaterThanOrEqual(6);
  });
});

describe("silver", () => {
  it("is a colour every picker offers, drawn at #A8ADB4 and named Silver", () => {
    expect(MAUS_COLOR_NAMES).toContain("silver");
    expect(MAUS_COLORS.silver).toBe("#A8ADB4");
    expect(t(MAUS_COLOR_LABEL.silver)).toBe("Silver");
  });
});

describe("chrome", () => {
  it("is a colour every picker offers, named Chrome, whose swatch is smooth polished steel", () => {
    expect(MAUS_COLOR_NAMES).toContain("chrome");
    expect(t(MAUS_COLOR_LABEL.chrome)).toBe("Chrome");
    const swatch = colorSwatch("chrome");
    expect(swatch.startsWith("radial-gradient(")).toBe(true);
    expect(swatch).not.toContain("repeating");
    for (const tone of CHROME_GRADIENT) expect(swatch).toContain(tone);
    expect(colorSwatch("blue")).toBe(MAUS_COLORS.blue);
  });
});

describe("the lent computer's menu dots", () => {
  it("use the mascot colours, so a bot's dot there matches its mascot", () => {
    const table = /BOT_COLOR_HEX = Object\.freeze\(\{([^}]+)\}\)/.exec(readFileSync(new URL("../../electron/color-dot.mjs", import.meta.url), "utf8"))?.[1] ?? "";
    expect(Object.fromEntries([...table.matchAll(/(\w+): "(#[0-9A-F]{6})"/gi)].map(([, name, hex]) => [name, hex]))).toEqual(MAUS_COLORS);
  });
});
