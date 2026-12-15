// 给一个已安装的面板工具补上本地服务声明：改工具自己的 manifest.json 和注册表，两边保持一致。
// 服务声明属于工具，不属于宿主；这个脚本只是替图形界面做同一次写入（导入 zip 时也会带着它）。
//
// 用法：
//   node --experimental-strip-types scripts/media-team/attach-panel-tool-service.ts \
//     --id project-hub --service hub --command node --args service/index.mjs \
//     --cwd F:/project/project-hub --ready-url http://127.0.0.1:8791/ --env PORT=8791
//   node --experimental-strip-types scripts/media-team/attach-panel-tool-service.ts --id project-hub --service hub --remove
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "../../server/atomic.ts";
import { upsertPanelTool, PANEL_TOOLS_DIR, validateManifest, type PanelToolService } from "../../server/panel-tools.ts";

function options(name: string): string[] {
  const found: string[] = [];
  process.argv.forEach((value, index) => {
    if (value === `--${name}` && process.argv[index + 1] !== undefined) found.push(process.argv[index + 1]!);
  });
  return found;
}

function option(name: string): string | undefined {
  return options(name)[0];
}

const id = option("id");
if (!id) throw new Error("--id 必填，例如 project-hub");
const serviceId = option("service") ?? "main";
const manifestPath = join(PANEL_TOOLS_DIR, id, "manifest.json");
if (!existsSync(manifestPath)) throw new Error(`没有安装这个面板工具：${manifestPath}`);

const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
const services = Array.isArray(raw.services) ? [...(raw.services as PanelToolService[])] : [];
const remaining = services.filter((service) => service.id !== serviceId);

if (process.argv.includes("--remove")) {
  raw.services = remaining;
} else {
  const command = option("command");
  if (!command) throw new Error("--command 必填，例如 node");
  const env: Record<string, string> = {};
  for (const pair of options("env")) {
    const at = pair.indexOf("=");
    if (at <= 0) throw new Error(`--env 需要 KEY=VALUE：${pair}`);
    env[pair.slice(0, at)] = pair.slice(at + 1);
  }
  const service: PanelToolService = {
    id: serviceId,
    command,
    args: options("args").flatMap((value) => value.split(" ").filter(Boolean)),
    env,
    readyTimeoutMs: Number(option("ready-timeout") ?? 30_000),
    autoStart: !process.argv.includes("--no-auto-start"),
    ...(option("cwd") ? { cwd: option("cwd")! } : {}),
    ...(option("ready-url") ? { readyUrl: option("ready-url")! } : {}),
  };
  raw.services = [...remaining, service];
}

const checked = validateManifest(raw, id);
if (!checked.ok) throw new Error(checked.error);

writeFileAtomic(manifestPath, JSON.stringify({ ...raw, services: checked.manifest.services }, null, 2), { mode: 0o600 });
const tool = upsertPanelTool({
  id,
  name: checked.manifest.name,
  version: checked.manifest.version,
  description: checked.manifest.description,
  capabilities: checked.manifest.capabilities,
  entry: checked.manifest.entry,
  ...(checked.manifest.webUrl ? { webUrl: checked.manifest.webUrl } : {}),
  styles: checked.manifest.styles,
  mcpServers: checked.manifest.mcpServers,
  services: checked.manifest.services,
  hostCapabilities: checked.manifest.hostCapabilities,
  position: checked.manifest.position,
  ...(typeof raw.codeHash === "string" ? { codeHash: raw.codeHash } : {}),
  defaultEnabled: checked.manifest.defaultEnabled,
  source: typeof raw.source === "string" ? raw.source : `package:${id}@${checked.manifest.version}`,
});
console.log(JSON.stringify({ ok: true, id, services: tool.services ?? [] }, null, 2));
