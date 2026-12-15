// 把面板工具安装目录里的 manifest.json 重新写进注册表（导入的离线版：不起 HTTP、不打包）。
// 用途：工具的清单在安装目录里被改过（新增 services / mcpEntries），需要让宿主重新读到它。
// 用法：node --experimental-strip-types scripts/media-team/resync-panel-tools.ts [--id project-hub]
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PANEL_TOOLS_DIR, upsertPanelTool, validateManifest, type PanelTool } from "../../server/panel-tools.ts";

const wanted = (() => {
  const at = process.argv.indexOf("--id");
  return at > 0 ? process.argv[at + 1] : null;
})();

const ids = wanted
  ? [wanted]
  : (await import("node:fs")).readdirSync(PANEL_TOOLS_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

const done: string[] = [];
for (const id of ids) {
  const manifestPath = join(PANEL_TOOLS_DIR, id, "manifest.json");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    continue;
  }
  const checked = validateManifest(raw, id);
  if (!checked.ok) throw new Error(`${id}: ${checked.error}`);
  const source = raw as Record<string, unknown>;
  const tool: Omit<PanelTool, "importedAt"> = {
    id,
    name: checked.manifest.name,
    version: checked.manifest.version,
    description: checked.manifest.description,
    capabilities: checked.manifest.capabilities,
    entry: checked.manifest.entry,
    ...(checked.manifest.webUrl ? { webUrl: checked.manifest.webUrl } : {}),
    styles: checked.manifest.styles,
    mcpServers: checked.manifest.mcpServers,
    mcpEntries: checked.manifest.mcpEntries,
    services: checked.manifest.services,
    hostCapabilities: checked.manifest.hostCapabilities,
    position: checked.manifest.position,
    ...(typeof source.codeHash === "string" ? { codeHash: source.codeHash } : {}),
    defaultEnabled: checked.manifest.defaultEnabled,
    source: typeof source.source === "string" ? source.source : `package:${id}@${checked.manifest.version}`,
  };
  upsertPanelTool(tool);
  done.push(`${id} (mcp ${tool.mcpEntries?.map((entry) => entry.name).join(",") || "-"}; services ${tool.services?.map((entry) => entry.id).join(",") || "-"})`);
}

console.log(JSON.stringify({ ok: true, synced: done }, null, 2));
