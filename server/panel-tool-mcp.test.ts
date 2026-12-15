// 面板工具自带的 MCP 服务器：宿主按清单自动登记、自动启用，客户不用再进设置页手填。
import { describe, expect, it } from "vitest";

import { panelToolMcpSync } from "./panel-tool-mcp.ts";
import type { PanelTool } from "./panel-tools.ts";

const tool = (name: string, entries: PanelTool["mcpEntries"]): PanelTool => ({
  id: name, name, version: "1.0.0", description: "fixture", capabilities: ["x"], entry: "panel.js",
  mcpServers: (entries ?? []).map((entry) => entry.name), ...(entries ? { mcpEntries: entries } : {}),
  position: "before-computer", defaultEnabled: false, importedAt: new Date().toISOString(), source: "fixture",
});

describe("面板工具自带 MCP 的自动登记", () => {
  it("清单没登记的补上并启用，写成宿主认识的 stdio 形状", () => {
    const sync = panelToolMcpSync(
      [tool("project-hub", [{ name: "project-hub", command: "node", args: ["F:/tools/project-hub/service/index.mjs", "--mcp"], env: {} }])],
      {},
    );
    expect(sync.added).toEqual(["project-hub"]);
    expect(sync.next["project-hub"]).toEqual({
      type: "stdio", command: "node", args: ["F:/tools/project-hub/service/index.mjs", "--mcp"], env: {}, enabled: true,
    });
  });

  it("已有条目不被覆盖，只把被关掉的重新启用", () => {
    const existing = { type: "stdio", command: "custom", args: ["--x"], env: { A: "1" }, enabled: false };
    const sync = panelToolMcpSync(
      [tool("demo", [{ name: "demo-mcp", command: "node", args: [], env: {} }])],
      { "demo-mcp": existing, other: { type: "stdio", command: "npx", args: [], enabled: true } },
    );
    expect(sync.added).toEqual([]);
    expect(sync.enabled).toEqual(["demo-mcp"]);
    expect(sync.next["demo-mcp"]).toEqual({ ...existing, enabled: true });
    expect(sync.next.other).toEqual({ type: "stdio", command: "npx", args: [], enabled: true });
  });

  it("没有 mcpEntries 的工具不碰注册表", () => {
    expect(panelToolMcpSync([tool("plain", undefined)], {}).next).toEqual({});
  });
});
