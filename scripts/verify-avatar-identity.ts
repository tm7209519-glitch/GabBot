// 头像识别度验证：把 avatar-identity-preview 挂到隔离预览里，用无头 Chrome 拍照。
// 只读真实的 src/ 组件（BotAvatar / CursorAvatar）和 shared/mascot-bodies，不碰任何用户数据。
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHeadlessChrome } from "./testing/headless-chrome.ts";
import { mountPreview } from "./testing/preview-fixture.ts";

const out = process.env.OMB_SHOT_OUT ?? join(tmpdir(), "maus-avatar-verify.png");
const preview = await mountPreview({ info: { url: "http://127.0.0.1:1" } }, {
  entry: "/scripts/testing/avatar-identity-preview.tsx",
  route: "/__avatar-identity.html",
  title: "Maus Avatar Identity Verification",
  logLevel: "warn",
});
const page = await openHeadlessChrome(join(tmpdir(), `maus-verify-${process.pid}`));
try {
  await page.send("Page.enable");
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 900, deviceScaleFactor: 2, mobile: false });
  await page.send("Page.navigate", { url: preview.previewUrl });
  // 等分配表渲染出来，说明 React 已经挂载完成。
  await page.until("document.querySelectorAll('table tbody tr').length >= 4", 30_000);
  await new Promise((r) => setTimeout(r, 600));

  // 把页面读数抄下来，截图之外再给一份文本证据。
  const report = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('table tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent));
    const sameColour = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent?.includes('同一颜色'))
      ?.querySelectorAll('svg').length;
    const sections = [...document.querySelectorAll('section')].map((s) => {
      const box = s.getBoundingClientRect();
      return { title: s.querySelector('h2')?.textContent ?? '', top: Math.round(box.top + window.scrollY), height: Math.round(box.height) };
    });
    return {
      rows,
      sameColourSwatches: sameColour,
      distinctTextures: new Set(rows.map((r) => r[2])).size,
      distinctAccessories: new Set(rows.map((r) => r[3])).size,
      distinctStates: new Set(rows.map((r) => r[4])).size,
      sections,
      pageHeight: document.documentElement.scrollHeight,
    };
  })()`);
  console.log("REPORT", JSON.stringify(report, null, 2));

  // 整页太高，一张图看不清配件细节，按节裁剪。
  const full = await page.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 1180, height: report.pageHeight, scale: 1 },
  });
  writeFileSync(out, Buffer.from(full.data, "base64"));
  console.log("SCREENSHOT", out);

  for (const section of report.sections as Array<{ title: string; top: number; height: number }>) {
    if (!section.title) continue;
    const slug = section.title.replace(/[^\p{Script=Han}a-z0-9]+/giu, "-").slice(0, 24);
    const clip = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: section.top, width: 1180, height: Math.min(section.height, 900), scale: 1 },
    });
    const path = out.replace(/\.png$/, `-${slug}.png`);
    writeFileSync(path, Buffer.from(clip.data, "base64"));
    console.log(`SECTION ${section.title} -> ${path}`);
  }

  // 高倍率聚焦：OMB_SHOT_FOCUS=关键字，放大拍那一节，用来核形状细节。
  const focus = process.env.OMB_SHOT_FOCUS;
  if (focus) {
    const target = (report.sections as Array<{ title: string; top: number; height: number }>)
      .find(s => s.title.includes(focus));
    if (!target) throw new Error(`没有标题包含「${focus}」的区块`);
    const scale = Number(process.env.OMB_SHOT_SCALE ?? 3);
    const shot = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: target.top, width: 1180, height: Math.min(target.height, 400), scale },
    });
    const path = out.replace(/\.png$/, `-FOCUS-${focus}.png`);
    writeFileSync(path, Buffer.from(shot.data, "base64"));
    console.log(`FOCUS ${target.title} @${scale}x -> ${path}`);

    // 逐个样本单独拍：整行缩在宽图里看不清形状，按每个格子的实际矩形放大输出。
    const swatches = await page.evaluate(`(() => {
      const section = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent?.includes(${JSON.stringify(focus)}));
      if (!section) return [];
      return [...section.querySelectorAll(':scope > div > div')].map((el) => {
        const b = el.getBoundingClientRect();
        return { label: el.textContent ?? '', x: b.left + window.scrollX, y: b.top + window.scrollY, width: b.width, height: b.height };
      }).filter((s) => s.width > 4 && s.height > 4);
    })()`);
    for (const s of swatches as Array<{ label: string; x: number; y: number; width: number; height: number }>) {
      const pad = 4;
      const shot = await page.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: {
          x: Math.round(s.x - pad),
          y: Math.round(s.y - pad),
          width: Math.round(s.width + pad * 2),
          height: Math.round(s.height + pad * 2),
          scale: Number(process.env.OMB_SHOT_SWATCH_SCALE ?? 4),
        },
      });
      const name = s.label.trim().replace(/[^\p{Script=Han}a-z0-9]+/giu, "-");
      const path = out.replace(/\.png$/, `-SW-${name}.png`);
      writeFileSync(path, Buffer.from(shot.data, "base64"));
      console.log(`SWATCH ${s.label.trim()} -> ${path}`);
    }
  }
} finally {
  page.close();
  await preview.close();
}
