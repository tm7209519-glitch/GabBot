import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import {
  buildCapabilityDictionary,
  getPanelTool,
  listPanelTools,
  panelToolIdError,
  panelToolsForBot,
  removePanelTool,
  upsertPanelTool,
  validateManifest,
} from "./panel-tools.ts";

const manifest = (id: string, capabilities = ["content-harvest"]) => ({
  id,
  name: "线索采集",
  version: "1.0.0",
  description: "按关键词/平台采集内容、检索内容库、做选题与榜单分析。",
  capabilities,
  entry: "panel.js",
  mcpServers: ["hctool-media-harvest"],
  position: "before-computer" as const,
  defaultEnabled: false,
  source: `package:${id}@1.0.0`,
});

describe("面板工具注册表", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("upsert + list + get", () => {
    upsertPanelTool(manifest("lead-harvest"));
    expect(listPanelTools().map((t) => t.id)).toEqual(["lead-harvest"]);
    expect(getPanelTool("lead-harvest")?.capabilities).toEqual(["content-harvest"]);
  });

  it("upsert 覆盖同 id 旧版本", () => {
    upsertPanelTool(manifest("lead-harvest"));
    upsertPanelTool({ ...manifest("lead-harvest"), version: "2.0.0" });
    expect(getPanelTool("lead-harvest")?.version).toBe("2.0.0");
    expect(listPanelTools()).toHaveLength(1);
  });

  it("remove 幂等", () => {
    upsertPanelTool(manifest("lead-harvest"));
    expect(removePanelTool("lead-harvest")).toBe(true);
    expect(removePanelTool("lead-harvest")).toBe(false);
    expect(listPanelTools()).toEqual([]);
  });

  it("panelToolsForBot 丢弃未知 id", () => {
    upsertPanelTool(manifest("lead-harvest"));
    const tools = panelToolsForBot(["lead-harvest", "unknown-tool"]);
    expect(tools.map((t) => t.id)).toEqual(["lead-harvest"]);
  });

  it("buildCapabilityDictionary 派生能力字典", () => {
    upsertPanelTool(manifest("lead-harvest", ["content-harvest", "lead-mining"]));
    const dict = buildCapabilityDictionary([
      { id: "a", name: "斗斗", panelTools: ["lead-harvest"] },
      { id: "b", name: "别的助手", panelTools: [] },
      { id: "c", name: "未知工具", panelTools: ["nope"] },
    ]);
    expect(dict).toEqual([
      { botId: "a", botName: "斗斗", capabilities: ["content-harvest", "lead-mining"], panelTools: ["lead-harvest"] },
    ]);
  });

  it("validateManifest 校验 id 与目录名一致", () => {
    const rawManifest = {
      name: "线索采集",
      version: "1.0.0",
      description: "按关键词/平台采集内容。",
      capabilities: ["content-harvest"],
      entry: "panel.js",
    };
    expect(validateManifest(rawManifest, "lead-harvest")).toMatchObject({ ok: true, id: "lead-harvest" });
    expect(validateManifest({ ...rawManifest, id: "other" }, "lead-harvest").ok).toBe(false);
  });

  it("声明主应用模型能力，并兼容没有这个字段的旧清单", () => {
    const raw = {
      name: "GEOFlow", version: "1.0.0", description: "GEO workflow", capabilities: ["geo"], entry: "panel.js",
    };
    expect(validateManifest(raw, "geoflow")).toMatchObject({ ok: true, manifest: { hostCapabilities: [] } });
    expect(validateManifest({ ...raw, hostCapabilities: ["model"] }, "geoflow")).toMatchObject({ ok: true, manifest: { hostCapabilities: ["model"] } });
    expect(validateManifest({ ...raw, hostCapabilities: ["filesystem"] }, "geoflow").ok).toBe(false);
  });

  it("panelToolIdError 拒绝非法 id", () => {
    expect(panelToolIdError("lead-harvest")).toBeNull();
    expect(panelToolIdError("LeadHarvest")).toBeTruthy();
    expect(panelToolIdError("lead_harvest")).toBeTruthy();
  });
});
