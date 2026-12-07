import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";

import { DATA_DIR } from "./config.ts";
import { installPanelToolPackage, PANEL_TOOL_IMPORT_BODY_LIMIT, PANEL_TOOL_PACKAGE_LIMITS, parsePanelToolPackage, panelToolPackageDirectory, readPanelToolPackageFile } from "./panel-tool-package.ts";

function source(version = "1.0.0", text = "export default function Panel() { return 'v1'; }") {
  return new Map([
    ["manifest.json", JSON.stringify({ id: "demo-panel", name: "示例面板", version, description: "独立开发示例。", capabilities: ["demo"], entry: "panel.js" })],
    ["panel.js", text],
    ["panel.css", ".demo { color: white; }"],
  ]);
}

describe("独立面板工具包", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  it("校验并安装文本 bundle，同 id 升级替换代码", () => {
    const first = parsePanelToolPackage(source());
    installPanelToolPackage(first);
    expect(readPanelToolPackageFile("demo-panel", "panel.js")?.text).toContain("v1");
    expect(readPanelToolPackageFile("demo-panel", "panel.css")?.contentType).toBe("text/css; charset=utf-8");

    const second = parsePanelToolPackage(source("1.1.0", "export default function Panel() { return 'v2'; }"));
    installPanelToolPackage(second);
    expect(readPanelToolPackageFile("demo-panel", "panel.js")?.text).toContain("v2");
    expect(readFileSync(join(panelToolPackageDirectory("demo-panel"), "manifest.json"), "utf8")).toContain("1.1.0");
  });

  it("拒绝目录穿越、额外二进制和非法清单", () => {
    expect(() => parsePanelToolPackage(new Map([...source(), ["../../secret.js", "x"]]))).toThrow(/路径无效/);
    expect(() => parsePanelToolPackage(new Map([...source(), ["payload.exe", "x"]]))).toThrow(/文本资源/);
    expect(() => parsePanelToolPackage(new Map([...source(), ["nested/panel.js", "x"]]))).not.toThrow();
    expect(() => parsePanelToolPackage(new Map([...source(), ["a/b/c/d/e.js", "x"]]))).toThrow(/路径无效/);
  });

  it("非法版本不影响已经安装的文件", () => {
    installPanelToolPackage(parsePanelToolPackage(source()));
    expect(() => parsePanelToolPackage(new Map([...source("not-a-version", "new"), ["bad.json", "{"]]))).toThrow();
    expect(readPanelToolPackageFile("demo-panel", "panel.js")?.text).toContain("v1");
    expect(readPanelToolPackageFile("demo-panel", "../bots.json")).toBeNull();
  });

  it("已有非法文件时不跟随它读取资源", () => {
    installPanelToolPackage(parsePanelToolPackage(source()));
    writeFileSync(join(panelToolPackageDirectory("demo-panel"), "manifest.json"), "not a directory");
    expect(readPanelToolPackageFile("demo-panel", "missing.js")).toBeNull();
  });

  it("接受接近 1 MB 的真实入口 bundle，并让导入请求体上限高于包上限", () => {
    const bundle = `export default function Panel() { return "${"x".repeat(986_000)}"; }`;
    const parsed = parsePanelToolPackage(source("1.0.0", bundle));
    expect(parsed.files.find((file) => file.path === "panel.js")!.bytes).toBeGreaterThan(980_000);
    installPanelToolPackage(parsed);
    expect(readPanelToolPackageFile("demo-panel", "panel.js")?.text).toContain("xxxx");

    expect(PANEL_TOOL_IMPORT_BODY_LIMIT).toBeGreaterThan(PANEL_TOOL_PACKAGE_LIMITS.totalBytes);
    expect(PANEL_TOOL_PACKAGE_LIMITS.entryBytes).toBeGreaterThanOrEqual(1024 * 1024);
  });

  it("仍然拒绝超过 4 MB 总大小的工具包", () => {
    const huge = `export default function Panel() { return "${"y".repeat(5 * 1024 * 1024)}"; }`;
    expect(() => parsePanelToolPackage(source("1.0.0", huge))).toThrow(/文件过大/);
  });
});
