import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MASCOT_BODIES, MASCOT_BODY_IDS } from "../../shared/mascot-bodies";
import { MASCOT_ACCESSORIES, mascotAccessoryFor } from "@/lib/mascot";
import { CursorAvatar } from "./CursorAvatar";
import { VIEW_SPAN } from "./mascot-motion";

// 胡扯AI 定制：配件层（第三识别维度）与五官放大的渲染测试。
//
// 这两件事都会在某些体型上「静默失效」——SVG 照样输出，只是形状看不见、或者脸被身体裁掉。
// 代码审查看不出来，只能靠换算到像素的断言兜住。
const render = (props: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(CursorAvatar, {
      silhouette: MASCOT_BODIES.h,
      gradient: ["#ff0000", "#dd0000", "#aa0000"],
      size: 44,
      ...props,
    })
  );

const px = (units: number, size: number) => units * (size / VIEW_SPAN);

/** 戴在头上的那几件：要横跨整个头，窄体型装不下。 */
const HEAD_ACCESSORIES = new Set(["cap", "crown", "headphones", "antenna"]);

/** 从带 data-role 的 <g> 上取它的 scale。 */
const scaleOfRole = (html: string, role: string) => {
  const tag = new RegExp(`<g[^>]*data-role="${role}"[^>]*>`).exec(html)?.[0] ?? "";
  return Number(/scale\(([\d.]+)\)/.exec(tag)?.[1] ?? 0);
};
/** 配件那一段的内容，不含脸和纹理。 */
const accessoryBlock = (html: string) => {
  const at = html.indexOf('data-role="accessory"');
  if (at === -1) return "";
  return html.slice(html.indexOf(">", at) + 1, html.indexOf("</g>", at));
};

describe("CursorAvatar accessory layer", () => {
  it("draws something for every accessory except none", () => {
    for (const accessory of MASCOT_ACCESSORIES) {
      const html = render({ accessory });
      const block = accessoryBlock(html);
      if (accessory === "none") {
        expect(block, "none 不该画任何东西").toBe("");
        continue;
      }
      expect(block, `${accessory} 应该画出几何`).not.toBe("");
      // NaN 混进属性会让浏览器整块不画，是最隐蔽的失效方式。
      expect(html, `${accessory} leaked NaN`).not.toContain("NaN");
      expect(html, `${accessory} leaked undefined`).not.toContain("undefined");
    }
  });

  it("keeps the accessory out of the body clip, so hats can overhang", () => {
    // 帽檐、耳罩、王冠本来就要探出 H 的轮廓，被 clipPath 圈住就没了形状。
    const html = render({ accessory: "cap" });
    const clipStart = html.indexOf('clip-path="url(#');
    expect(clipStart, "应该有被裁剪的身体层").toBeGreaterThan(-1);
    const clipEnd = html.indexOf("</g>", clipStart);
    const cap = html.indexOf('data-role="accessory"');
    expect(cap, "配件应该画在被裁剪的身体层之后").toBeGreaterThan(clipEnd);
  });

  it("scales line work with the avatar so thin parts stay visible when small", () => {
    // 眼镜环和耳机横梁是描边件。写死单位会在 20px 上掉到 1px 以下，糊成灰。
    for (const size of [20, 26, 32, 44, 64]) {
      const html = render({ accessory: "glasses", size });
      const strokes = [...accessoryBlock(html).matchAll(/stroke-width="([\d.]+)"/g)].map(m => Number(m[1]));
      expect(strokes.length, `${size}px 的眼镜应有描边`).toBeGreaterThan(0);
      for (const stroke of strokes) {
        expect(px(stroke, size), `眼镜描边在 ${size}px 上应有 1.5px`).toBeGreaterThanOrEqual(1.5 - 0.01);
      }
    }
  });

  it("keeps hat-shaped accessories above the eyes", () => {
    // 帽子/王冠的纵向落点是脸部坐标系里的写死常数，不随尺寸变。
    // 这里解析出它们的最低点，守住「整体都在眼睛之上」：眼睛最高点在 face_y ≈ 67.6
    // （H 横杠顶面 57.3，眼睛顶部 67.6，两者之间只有 10 单位，是最容易踩线的地方）。
    const EYE_TOP = 67.6;
    const lowestY = (html: string) => {
      const block = accessoryBlock(html);
      // 取所有坐标对里的 y（第二个数），忽略那些明显是 x 的孤立大值。
      const nums = [...block.matchAll(/(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)]
        .flatMap(m => [Number(m[2])]);
      return Math.max(...nums.filter(v => v > -60 && v < 240));
    };
    for (const accessory of ["cap", "crown"] as const) {
      const html = render({ accessory });
      expect(lowestY(html), `${accessory} 不该压到眼睛`.slice(0, 60))
        .toBeLessThan(EYE_TOP);
    }
  });
});

describe("CursorAvatar face zoom", () => {
  it("enlarges the face by the default zoom where the body has room", () => {
    const a = scaleOfRole(render({ faceScale: 1 }), "face");
    const b = scaleOfRole(render({ faceScale: 1.15 }), "face");
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
  });

  it("clamps the zoom to each body's own headroom", () => {
    // 箭头形余量是 0：请求 1.15 也必须被夹回 1，否则眼睛会被身体裁掉。
    const cursor = renderToStaticMarkup(
      createElement(CursorAvatar, {
        silhouette: MASCOT_BODIES.cursor,
        gradient: ["#ff0000", "#dd0000", "#aa0000"],
        size: 44,
        faceScale: 1.15,
      })
    );
    expect(scaleOfRole(cursor, "face")).toBeCloseTo(MASCOT_BODIES.cursor.anchor.scale, 4);

    // H 有余量，应该真的放大。
    expect(scaleOfRole(render({ faceScale: 1.15 }), "face"))
      .toBeGreaterThan(MASCOT_BODIES.h.anchor.scale);
  });

  it("bakes a zoom ceiling of at least 1 for every body", () => {
    for (const id of MASCOT_BODY_IDS) {
      const cap = MASCOT_BODIES[id].maxFaceZoom;
      expect(cap, `${id} 应带 maxFaceZoom`).toBeTypeOf("number");
      expect(cap, `${id} 的放大上限不该小于 1`).toBeGreaterThanOrEqual(1);
    }
  });

  it("scales face-hugging accessories with the face but not head-mounted ones", () => {
    // 眼镜贴在五官上，必须跟着放大，否则瞳孔会跑出镜片；
    // 帽子挂在头形上，不能跟着放大，否则会被顶出 H 的凹口。
    const glassesBase = scaleOfRole(render({ accessory: "glasses", faceScale: 1 }), "accessory");
    const glassesZoom = scaleOfRole(render({ accessory: "glasses", faceScale: 1.15 }), "accessory");
    const capBase = scaleOfRole(render({ accessory: "cap", faceScale: 1 }), "accessory");
    const capZoom = scaleOfRole(render({ accessory: "cap", faceScale: 1.15 }), "accessory");

    expect(glassesBase).toBeGreaterThan(0);
    expect(glassesZoom).toBeGreaterThan(glassesBase);
    expect(capZoom).toBeCloseTo(capBase, 4);
  });
});

describe("mascotAccessoryFor", () => {
  it("gives the same bot the same accessory every time", () => {
    expect(mascotAccessoryFor("Pearl", "coral")).toBe(mascotAccessoryFor("Pearl", "coral"));
  });

  it("spreads a crowd of bots across the whole catalog", () => {
    const names = Array.from({ length: 24 }, (_, i) => `Bot ${i}`);
    const used = new Set(names.map(n => mascotAccessoryFor(n, "blue")));
    expect(used.size).toBeGreaterThanOrEqual(6);
  });

  it("never puts a head-mounted accessory on a body too narrow to hold it", () => {
    // 箭头形/盾牌形的脸部余量是 1，帽檐探出轮廓后白对白消失，看起来像「帽子被削掉半边」。
    // 这类身体必须退到贴脸件，否则画出来是坏的。
    const names = Array.from({ length: 40 }, (_, i) => `Bot ${i}`);
    for (const name of names) {
      for (const headroom of [MASCOT_BODIES.cursor.maxFaceZoom, MASCOT_BODIES.shield.maxFaceZoom]) {
        expect(HEAD_ACCESSORIES.has(mascotAccessoryFor(name, "blue", headroom)), name).toBe(false);
      }
    }
  });

  it("still gives wide bodies the whole catalog", () => {
    const names = Array.from({ length: 40 }, (_, i) => `Bot ${i}`);
    const used = new Set(names.map(n => mascotAccessoryFor(n, "blue", MASCOT_BODIES.h.maxFaceZoom)));
    // H 的余量够，头顶件不该被过滤掉。
    expect([...used].some(a => HEAD_ACCESSORIES.has(a))).toBe(true);
  });
});
