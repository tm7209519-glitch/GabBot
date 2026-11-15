import { describe, expect, it } from "vitest";

import { isPickedBotName, namesFor, pickBotName } from "./names.ts";

const HAN = /[\u4e00-\u9fff]/;
const LATIN = /[A-Za-z]/;

describe("the pool a language picks from", () => {
  const simplified = namesFor("zh");
  const traditional = namesFor("zh-TW");
  const english = namesFor("en");

  it("is Chinese-scripted when the app is in Chinese, and the same pool however the tag is spelled", () => {
    expect(simplified.length).toBeGreaterThan(10);
    for (const name of simplified) {
      expect(name, `zh pool holds ${name}`).toMatch(HAN);
      expect(name, `zh pool holds ${name}`).not.toMatch(LATIN);
    }
    for (const language of ["zh", "zh-CN", "zh-Hans", "zh-Hans-CN"]) {
      expect(namesFor(language), language).toEqual(simplified);
    }
  });

  it("is traditional for Taiwanese Chinese, following the app's own zh-Hant aliases", () => {
    for (const language of ["zh-TW", "zh-Hant", "zh-HK", "zh-MO"]) {
      expect(namesFor(language), language).toEqual(traditional);
    }
    // 兩面都要鎖住：繁體池不能混進簡體字，簡體池用的字也必須真的是簡體，
    // 否则两个池子可能同时写着同一个字形，等于只做了一半的工作。
    expect(traditional.join("")).not.toMatch(/[汤麦圆风颜柠铁]/);
    expect(simplified).toContain("汤圆");
    expect(traditional).toContain("湯圓");
  });

  it("holds the same number of names in both Chinese pools, so neither can drift out of step", () => {
    expect(traditional.length).toBe(simplified.length);
  });

  it("stays English for every other language, including none at all", () => {
    for (const name of english) expect(name).toMatch(LATIN);
    for (const language of ["fr", "de", "pt-BR", undefined]) {
      expect(namesFor(language as string | undefined), String(language)).toEqual(english);
    }
  });
});

describe("picking a name that is not already taken", () => {
  it("never repeats a name in use", () => {
    const taken = namesFor("zh").slice(0, 3);
    for (let i = 0; i < 40; i++) expect(taken).not.toContain(pickBotName(taken, "zh"));
  });

  it("numbers a name once the whole pool is used up, in the language's own script", () => {
    const taken = [...namesFor("zh")];
    const next = pickBotName(taken, "zh");
    expect(next).toMatch(/^[\u4e00-\u9fff]+ 2$/);
    expect(taken).toContain(next.replace(/ 2$/, ""));
  });

  it("gives an English name when there is no language to go on", () => {
    expect(pickBotName([], undefined)).toMatch(LATIN);
  });
});

describe("telling an assigned name from one the user typed", () => {
  it("knows the names of every pool, or a Chinese bot's name reads as user input", () => {
    expect(isPickedBotName("拾光")).toBe(true);
    expect(isPickedBotName("小滿")).toBe(true);
    expect(isPickedBotName("Rocket")).toBe(true);
  });

  it("accepts the numbered form the pool overflows into", () => {
    expect(isPickedBotName("拾光 2")).toBe(true);
    expect(isPickedBotName("Rocket 3")).toBe(true);
  });

  it("treats a name the server could not have given as the user's own", () => {
    expect(isPickedBotName("张三丰")).toBe(false);
    expect(isPickedBotName("My Assistant")).toBe(false);
  });
});
