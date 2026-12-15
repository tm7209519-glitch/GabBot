// 胡扯AI 定制：面板工具（Panel Tool）注册表 —— 可独立开发、可打包导入、可按 bot 注册的可视化能力包。
//
// 为什么单独一个文件：这是「自媒体 AI 团队」产品化的核心解耦层。主应用只拥有
// 「注册表 + 渲染槽位 + 管理 + 能力字典」框架，不拥有任何面板工具的业务逻辑。
// 范式照抄现有 skill 系统（manifest 校验、按 bot 分配、导入），差异只在：Panel Tool
// 是可视化 React 组件，而不是纯文本指令。
//
// 存储：`~/.openmausbot/panel-tools.json`（注册表），面板工具本体在
// `~/.openmausbot/panel-tools/<id>/`（manifest.json + panel.js）。

import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

export const PANEL_TOOLS_DIR = join(DATA_DIR, "panel-tools");
export const PANEL_TOOLS_INDEX = join(DATA_DIR, "panel-tools.json");

/** 面板工具 id：小写 kebab，与 skill id / MCP name 约定一致。 */
const PANEL_TOOL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** 能力名：小写 kebab，一个面板工具可声明多个。 */
const CAPABILITY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** 安全文件名（不含路径分隔/隐藏/设备名），panel.js 等前端 bundle 用。 */
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** tab 相对位置：本期只支持插到 computer tab 前。 */
export const PANEL_TOOL_POSITIONS = ["before-computer"] as const;
export type PanelToolPosition = (typeof PANEL_TOOL_POSITIONS)[number];
export const PANEL_TOOL_HOST_CAPABILITIES = ["model"] as const;
export type PanelToolHostCapability = (typeof PANEL_TOOL_HOST_CAPABILITIES)[number];

/**
 * 面板工具自己的本地服务（可多个）。工具在 manifest 里声明它，宿主持有启动、探活与看护，
 * 宿主代码里不出现任何工具的路径：换机器、换目录、换启动方式都只改工具自己的清单。
 */
export interface PanelToolService {
  /** 服务名：小写 kebab，和工具 id 同一约定，用于状态查询与手动重试。 */
  id: string;
  /** 可执行程序：绝对路径、相对工具安装目录的路径，或 PATH 上的命令名（node、pnpm、python）。 */
  command: string;
  args: string[];
  /** 工作目录：相对工具安装目录，或绝对路径（独立工程目录）。缺省为工具安装目录。 */
  cwd?: string;
  /** 追加到宿主环境变量之上的值；工具自己的端口、数据目录写在这里。 */
  env: Record<string, string>;
  /** 就绪探测地址（本机 http/https）。宿主在超时内轮询它，能应答即视为就绪。 */
  readyUrl?: string;
  /** 就绪探测超时，毫秒。 */
  readyTimeoutMs: number;
  /** 默认随宿主启动；false 表示只在面板手动点启动时才拉起。 */
  autoStart: boolean;
}

/** 面板工具自带的 MCP 服务器：清单里写清楚怎么启动，宿主导入后自动登记并启用，客户不用手调。 */
export interface PanelToolMcpEntry {
  /** MCP 服务器名，与 manifest.mcpServers 里的名字一致。 */
  name: string;
  command: string;
  args: string[];
  /** 环境变量：追加在宿主环境之上。 */
  env: Record<string, string>;
}

/** 一个已注册面板工具的运行时描述。 */
export interface PanelTool {
  id: string;
  name: string;
  version: string;
  description: string;
  capabilities: string[];
  entry: string;
  /** 胡扯AI 定制：iframe 型面板工具的入口 URL（http/https loopback）。与 entry 二选一；有 webUrl 时前端直接 iframe 嵌入该工具自己的 Web UI，不复刻界面。 */
  webUrl?: string;
  mcpServers: string[];
  /** 自带 MCP 服务器的启动方式；宿主据此自动登记，不用人再进设置页添加。 */
  mcpEntries?: PanelToolMcpEntry[];
  /** 本地服务：宿主启动时自动拉起（见 server/panel-tool-services.ts）。 */
  services?: PanelToolService[];
  /** 主应用代理能力；model 只允许无工具的文本生成，不暴露模型凭证。 */
  hostCapabilities?: PanelToolHostCapability[];
  /** React 型工具包的样式表（相对安装目录），按 codeHash 刷新。 */
  styles?: string[];
  position: PanelToolPosition;
  /** React 型工具包的唯一代码版本；升级后客户端用它刷新 ESM import 缓存。 */
  codeHash?: string;
  defaultEnabled: boolean;
  importedAt: string;
  source: string;
}

/** 就绪探测只接受本机 HTTP(S) 地址：它由宿主在后台轮询，不该打到别处。 */
const panelToolServiceSchema = z.object({
  id: z.string().regex(PANEL_TOOL_ID),
  command: z.string().trim().min(1).max(400),
  args: z.array(z.string().max(2_000)).max(64).default([]),
  cwd: z.string().trim().min(1).max(400).optional(),
  env: z.record(z.string().max(200), z.string().max(8_000)).default({}),
  readyUrl: z.string().url().max(2_048).refine((value) => /^https?:\/\//.test(value), "就绪地址必须是 http(s)").optional(),
  readyTimeoutMs: z.number().int().min(1_000).max(300_000).default(30_000),
  autoStart: z.boolean().default(true),
}).strict();

const PANEL_TOOL_SERVICES = z.array(panelToolServiceSchema).max(8).default([])
  .refine((services) => new Set(services.map((service) => service.id)).size === services.length, "服务 id 不能重复");

const panelToolMcpSchema = z.object({
  name: z.string().regex(PANEL_TOOL_ID).max(64),
  command: z.string().trim().min(1).max(400),
  args: z.array(z.string().max(2_000)).max(64).default([]),
  env: z.record(z.string().max(200), z.string().max(8_000)).default({}),
}).strict();

const PANEL_TOOL_MCP_ENTRIES = z.array(panelToolMcpSchema).max(8).default([])
  .refine((entries) => new Set(entries.map((entry) => entry.name)).size === entries.length, "MCP 服务器名不能重复");

const panelToolSchema = z.object({
  id: z.string().regex(PANEL_TOOL_ID),
  name: z.string().trim().min(1).max(100),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: z.string().trim().min(1).max(4000),
  capabilities: z.array(z.string().regex(CAPABILITY)).min(1).max(64),
  entry: z.string().regex(SAFE_FILE).max(100),
  webUrl: z.string().url().max(2048).optional(),
  styles: z.array(z.string().regex(SAFE_FILE).max(100)).max(8).optional(),
  mcpServers: z.array(z.string()).max(64),
  mcpEntries: PANEL_TOOL_MCP_ENTRIES,
  services: PANEL_TOOL_SERVICES,
  hostCapabilities: z.array(z.enum(PANEL_TOOL_HOST_CAPABILITIES)).max(PANEL_TOOL_HOST_CAPABILITIES.length).default([]),
  position: z.enum(PANEL_TOOL_POSITIONS),
  codeHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  defaultEnabled: z.boolean(),
  importedAt: z.string(),
  source: z.string().max(2000),
});

export type PanelToolManifestInput = Omit<PanelTool, "importedAt">;

/** manifest.json 的字段（导入时读取），id 允许省略（用目录名）。 */
const manifestSchema = z.object({
  id: z.string().regex(PANEL_TOOL_ID).optional(),
  name: z.string().trim().min(1).max(100),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: z.string().trim().min(1).max(4000),
  capabilities: z.array(z.string().regex(CAPABILITY)).min(1).max(64),
  entry: z.string().regex(SAFE_FILE).max(100),
  webUrl: z.string().url().max(2048).optional(),
  styles: z.array(z.string().regex(SAFE_FILE).max(100)).max(8).default([]),
  mcpServers: z.array(z.string()).max(64).default([]),
  mcpEntries: PANEL_TOOL_MCP_ENTRIES,
  services: PANEL_TOOL_SERVICES,
  hostCapabilities: z.array(z.enum(PANEL_TOOL_HOST_CAPABILITIES)).max(PANEL_TOOL_HOST_CAPABILITIES.length).default([]),
  position: z.enum(PANEL_TOOL_POSITIONS).default("before-computer"),
  defaultEnabled: z.boolean().default(false),
}).strict();

export type PanelToolManifest = z.infer<typeof manifestSchema>;

type RegistryFile = { version: 1; tools: Record<string, PanelTool> };

function emptyRegistry(): RegistryFile {
  return { version: 1, tools: {} };
}

function loadRegistry(): RegistryFile {
  if (!existsSync(PANEL_TOOLS_INDEX)) return emptyRegistry();
  try {
    const parsed = JSON.parse(readFileSync(PANEL_TOOLS_INDEX, "utf8")) as { version?: unknown; tools?: unknown };
    const rawTools = parsed && typeof parsed.tools === "object" && parsed.tools !== null && !Array.isArray(parsed.tools)
      ? parsed.tools as Record<string, unknown> : {};
    const tools: Record<string, PanelTool> = {};
    for (const [id, value] of Object.entries(rawTools)) {
      const checked = panelToolSchema.safeParse(value);
      if (checked.success) tools[id] = checked.data;
    }
    return { version: 1, tools };
  } catch {
    return emptyRegistry();
  }
}

function saveRegistry(registry: RegistryFile): void {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  writeFileAtomic(PANEL_TOOLS_INDEX, JSON.stringify(registry, null, 2), { mode: 0o600 });
}

/** 所有已注册面板工具，按 id 排序。 */
export function listPanelTools(): PanelTool[] {
  return Object.values(loadRegistry().tools).sort((a, b) => a.id.localeCompare(b.id));
}

/** 单个面板工具，或 null。 */
export function getPanelTool(id: string): PanelTool | null {
  return loadRegistry().tools[id] ?? null;
}

/** 一个面板工具的能力集。 */
export function capabilitiesOf(tool: PanelTool): string[] {
  return [...tool.capabilities];
}

/** 面板工具 id 是否合法。 */
export function panelToolIdError(id: string): string | null {
  if (!PANEL_TOOL_ID.test(id)) return "面板工具 id 必须是小写字母、数字、连字符（kebab-case），如 lead-harvest。";
  return null;
}

/** 校验一个 manifest，id 缺省时用目录名。 */
export function validateManifest(value: unknown, directory: string): { ok: true; manifest: PanelToolManifest; id: string } | { ok: false; error: string } {
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue ? issue.path.join(".") : "manifest";
    return { ok: false, error: `manifest.json ${path}: ${issue?.message ?? "invalid"}` };
  }
  const manifest = parsed.data;
  const id = manifest.id ?? basename(directory);
  if (!PANEL_TOOL_ID.test(id) || id !== basename(directory)) {
    return { ok: false, error: `manifest.json id 与目录名不匹配：目录 ${basename(directory)}` };
  }
  return { ok: true, manifest: { ...manifest, id }, id };
}

/** 扫描面板工具目录，返回磁盘上存在但注册表缺失的候选（供管理界面显示"未注册工具"）。 */
export function scanPanelToolDirectories(): { id: string; manifest: PanelToolManifest }[] {
  if (!existsSync(PANEL_TOOLS_DIR)) return [];
  const found: { id: string; manifest: PanelToolManifest }[] = [];
  for (const name of readdirSync(PANEL_TOOLS_DIR).sort()) {
    const dir = join(PANEL_TOOLS_DIR, name);
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const value = JSON.parse(readFileSync(manifestPath, "utf8"));
      const checked = validateManifest(value, name);
      if (checked.ok) found.push({ id: checked.id, manifest: checked.manifest });
    } catch {
    }
  }
  return found;
}

/** 写入/覆盖一个面板工具注册项。 */
export function upsertPanelTool(input: PanelToolManifestInput): PanelTool {
  const registry = loadRegistry();
  const tool: PanelTool = { ...input, importedAt: new Date().toISOString() };
  registry.tools[input.id] = tool;
  saveRegistry(registry);
  return tool;
}

/** 移除一个面板工具注册项（不删磁盘目录；磁盘目录由管理界面单独处理）。 */
export function removePanelTool(id: string): boolean {
  const registry = loadRegistry();
  if (!registry.tools[id]) return false;
  delete registry.tools[id];
  saveRegistry(registry);
  return true;
}

/**
 * 改一个已注册面板工具的显示名与描述。id 不变，因此助手分配与升级关系都不受影响。
 * 名称与描述同时写回安装目录的 manifest.json，使磁盘与注册表一致。
 */
export function renamePanelTool(
  id: string,
  patch: { name?: string; description?: string },
): { ok: true; tool: PanelTool } | { ok: false; error: string } {
  const registry = loadRegistry();
  const existing = registry.tools[id];
  if (!existing) return { ok: false, error: "no such panel tool" };
  const name = patch.name?.trim();
  if (name !== undefined) {
    if (!name) return { ok: false, error: "名称不能为空" };
    if (name.length > 100) return { ok: false, error: "名称最多 100 个字符" };
  }
  const description = patch.description?.trim();
  if (description !== undefined) {
    // 注册表的 description 是 min(1)：空值会让下次读取时整个工具被丢弃。
    if (!description) return { ok: false, error: "描述不能为空" };
    if (description.length > 4000) return { ok: false, error: "描述最多 4000 个字符" };
  }
  const tool: PanelTool = {
    ...existing,
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
  };
  registry.tools[id] = tool;
  saveRegistry(registry);
  // 安装目录存在时同步 manifest.json，避免下次导入/查看时名称回退。
  const manifestPath = join(PANEL_TOOLS_DIR, id, "manifest.json");
  try {
    if (existsSync(manifestPath)) {
      const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      writeFileAtomic(manifestPath, JSON.stringify({
        ...raw,
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
      }, null, 2), { mode: 0o600 });
    }
  } catch {
    // 磁盘同步失败不回滚注册表：显示名已经生效，manifest 可被下一次导入覆盖。
  }
  return { ok: true, tool };
}

/** 一个 bot 的 panelTools 列表，解析成 PanelTool[]（未知 id 丢弃，保证 wire 层安全）。 */
export function panelToolsForBot(panelToolIds: readonly string[] | undefined): PanelTool[] {
  if (!panelToolIds?.length) return [];
  const registry = loadRegistry().tools;
  const out: PanelTool[] = [];
  for (const id of panelToolIds) {
    const tool = registry[id];
    if (tool) out.push(tool);
  }
  return out;
}

/** 能力字典：从所有 bot 的 panelTools 派生「谁有哪些能力」。 */
export interface CapabilityEntry {
  botId: string;
  botName: string;
  capabilities: string[];
  panelTools: string[];
}

export function buildCapabilityDictionary(
  bots: readonly { id: string; name: string; panelTools?: string[] }[],
): CapabilityEntry[] {
  const registry = loadRegistry().tools;
  return bots
    .filter((bot) => bot.panelTools?.length)
    .map((bot) => {
      const panelTools: string[] = [];
      const capabilities = new Set<string>();
      for (const id of bot.panelTools ?? []) {
        const tool = registry[id];
        if (!tool) continue;
        panelTools.push(id);
        for (const capability of tool.capabilities) capabilities.add(capability);
      }
      return { botId: bot.id, botName: bot.name, capabilities: [...capabilities].sort(), panelTools };
    })
    .filter((entry) => entry.capabilities.length);
}

/**
 * 胡扯AI 定制：给 bot 的系统提示词注入「你有哪些面板工具能力」。
 * 这是让 AI 员工明确知道自己右侧 tab 有哪些能力的关键——不是靠它自己猜，
 * 而是安装/注册面板工具后，系统提示词里直接告诉它。
 */
export function panelToolsSystemPrompt(panelToolIds: readonly string[] | undefined): string {
  const tools = panelToolsForBot(panelToolIds);
  if (!tools.length) return "";
  const lines = tools.map((tool) => {
    const caps = tool.capabilities.join("、");
    const desc = tool.description.replace(/[。.]\s*$/, "");
    const model = tool.hostCapabilities?.includes("model") ? "该工具可以调用你当前的大模型做无工具文本生成。" : "";
    return `- ${tool.name}（${tool.id}）：${desc}。能力：${caps}。${model}它在你的右侧面板（屏幕面板）里，是一个 tab；需要时直接使用它，或引导老板点开该 tab。`;
  });
  return (
    " 你的右侧面板（屏幕面板）里已安装并开启以下面板工具，它们就是你的能力：\n" +
    lines.join("\n") +
    "\n 当老板的需求涉及这些能力时，主动使用对应的面板工具，不要说自己没有这个能力或说它是独立的工具。"
  );
}
