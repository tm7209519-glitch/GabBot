import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MASCOT_BODIES } from "../../shared/mascot-bodies";
import { MASCOT_TEXTURES } from "@/lib/mascot";
import { CursorAvatar } from "./CursorAvatar";
import { VIEW_SPAN } from "./mascot-motion";

// 胡扯AI 定制：身体纹理的渲染测试。
// 纹理是「颜色之外的第二识别维度」，一旦它在小尺寸下退化成灰底，识别度就没了，
// 而这种失效在代码审查里看不出来（SVG 照样输出），只能靠断言单位换算后的像素值兜住。
const render = (texture: string | null, size = 44) => renderToStaticMarkup(
  createElement(CursorAvatar, {
    silhouette: MASCOT_BODIES.h,
    gradient: ["#ff0000", "#dd0000", "#aa0000"],
    size,
    texture,
  }),
);

/** 用户单位 → 屏幕像素：viewBox 是 VIEW_SPAN 宽、渲染成 size 像素。 */
const px = (units: number, size: number) => units * (size / VIEW_SPAN);

/** 只取 <pattern> 那一段，避开脸部的 mouth stroke-width，否则会误判。 */
const patternBlock = (html: string) => /<pattern[\s\S]*?<\/pattern>/.exec(html)?.[0] ?? "";
const patternCell = (html: string) => Number(/<pattern[^>]*\bwidth="([\d.]+)"/.exec(patternBlock(html))?.[1]);
const patternStrokes = (html: string) =>
  [...patternBlock(html).matchAll(/stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
const patternBlocks = (html: string) =>
  [...patternBlock(html).matchAll(/<rect[^>]*\bwidth="([\d.]+)"/g)].map((m) => Number(m[1]));
/** dots 画的是圆点，没有 stroke，用直径当「线宽」判断。 */
const patternDotWidth = (html: string) =>
  Number(/<circle[^>]*\br="([\d.]+)"/.exec(patternBlock(html))?.[1] ?? 0) * 2;

const SIZES = [16, 20, 26, 32, 44, 64, 96];
// 头像在应用里出现的最小尺寸是侧栏分组里的 20px；44px 是列表行的常规尺寸。
const SMALLEST = 20;

describe("CursorAvatar body texture", () => {
  it("draws real pattern geometry for every texture in the catalog", () => {
    for (const texture of MASCOT_TEXTURES) {
      const html = render(texture, 44);
      expect(html, `${texture} should emit a pattern`).toContain("<pattern");
      expect(html, `${texture} should be painted`).toContain("url(#");
      // NaN / undefined 混进 SVG 属性会让浏览器整块不画，是最隐蔽的失效方式。
      expect(html, `${texture} leaked NaN`).not.toContain("NaN");
      expect(html, `${texture} leaked undefined`).not.toContain("undefined");
    }
  });

  it("gives every texture a pattern id scoped to its own instance", () => {
    // 同一个渲染树里的两个 Maus 必须拿到不同的 id，否则后一个的图案会覆盖前一个。
    // 两个 Avatar 放在一个树里，才是应用里 `useId` 真正面对的场面。
    const html = renderToStaticMarkup(createElement("div", null,
      createElement(CursorAvatar, {
        key: "a", silhouette: MASCOT_BODIES.h, gradient: ["#ff0000", "#dd0000", "#aa0000"], size: 44, texture: "dots",
      }),
      createElement(CursorAvatar, {
        key: "b", silhouette: MASCOT_BODIES.h, gradient: ["#0000ff", "#0000cc", "#000099"], size: 44, texture: "dots",
      }),
    ));
    const ids = [...html.matchAll(/<pattern id="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    // 每个图案都要真的被某个 rect 引用上。
    for (const id of ids) expect(html).toContain(`fill="url(#${id})"`);
  });

  it("keeps strokes and dots at or above one device pixel at every size", () => {
    for (const texture of MASCOT_TEXTURES) {
      for (const size of SIZES) {
        const html = render(texture, size);
        const strokes = patternStrokes(html);
        const dot = patternDotWidth(html);
        const blocks = patternBlocks(html);
        const painted = strokes.length + blocks.length + (dot ? 1 : 0);
        expect(painted, `${texture} at ${size}px paints nothing`).toBeGreaterThan(0);
        for (const w of strokes) expect(px(w, size), `${texture} stroke at ${size}px`).toBeGreaterThanOrEqual(1);
        if (dot) expect(px(dot, size), `${texture} dot at ${size}px`).toBeGreaterThanOrEqual(1);
        // checks 用色块而不是线，最窄的块也要够粗。
        for (const w of blocks) expect(px(w, size), `${texture} block at ${size}px`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("coarsens the pattern on tiny avatars so it never blurs into flat grey", () => {
    for (const texture of MASCOT_TEXTURES) {
      for (const size of SIZES) {
        // 20px 头像上按比例缩放只剩 3.3px 一格，糊成一片灰 —— 加下限后至少 6px 一格。
        expect(px(patternCell(render(texture, size)), size), `${texture} cell at ${size}px`).toBeGreaterThanOrEqual(5);
      }
    }
  });

  it("keeps the verified 44px look untouched by the small-size floor", () => {
    // 下限只在 32px 以下生效；44px 是列表行头像的基准尺寸，观感不能被动到。
    const cell = px(patternCell(render("stripes", 44)), 44);
    const stroke = px(patternStrokes(render("stripes", 44))[0]!, 44);
    expect(cell).toBeCloseTo(7.33, 1);
    expect(stroke).toBeCloseTo(1.61, 1);
  });

  it("changes nothing when no texture is requested", () => {
    const html = render(null, 44);
    expect(html).not.toContain("<pattern");
    expect(html).not.toContain("-texture");
    // 渐变和裁剪路径不依赖纹理，仍然要在。
    expect(html).toContain("-grad");
    expect(html).toContain("-clip");
  });

  it("stays legible at the smallest size the app renders", () => {
    const html = render("crosshatch", SMALLEST);
    expect(px(patternCell(html), SMALLEST)).toBeGreaterThanOrEqual(5);
    expect(px(patternStrokes(html)[0]!, SMALLEST)).toBeGreaterThanOrEqual(1);
  });
});
