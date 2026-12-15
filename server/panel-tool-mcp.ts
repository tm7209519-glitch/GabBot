// 胡扯AI 定制：面板工具自带的 MCP 服务器由宿主自动登记。
//
// 为什么需要它：面板工具说「我依赖 project-hub 这个 MCP」，但宿主只会按名字去 config.mcpServers 里找；
// 找不到就一个工具都没有，客户得自己去设置页照着手册再填一遍命令。这个模块把「工具声明的启动方式」
// 变成注册表里的条目：导入工具后第一次启动就自动登记并启用，客户不用碰设置页。
//
// 纪律：只补缺、不覆盖已存在的条目（客户手填的参数优先）；不写宿主不认识的字段（存储格式是 strict 的）。
import type { PanelTool } from "./panel-tools.ts";

export interface PanelToolMcpSync {
  /** 合并后的 mcpServers 表。 */
  next: Record<string, unknown>;
  /** 这次新登记的名字。 */
  added: string[];
  /** 已存在但被关掉、这次重新启用的名字。 */
  enabled: string[];
  /** 客户自己关掉的：不动，只记一笔。 */
  keptOff: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function panelToolMcpSync(tools: readonly PanelTool[], current: Record<string, unknown>): PanelToolMcpSync {
  const next: Record<string, unknown> = { ...current };
  const added: string[] = [];
  const enabled: string[] = [];
  const keptOff: string[] = [];

  for (const tool of tools) {
    for (const entry of tool.mcpEntries ?? []) {
      const existing = next[entry.name];
      if (existing === undefined) {
        next[entry.name] = {
          type: "stdio",
          command: entry.command,
          args: [...entry.args],
          env: { ...entry.env },
          enabled: true,
        };
        added.push(entry.name);
        continue;
      }
      if (!isObject(existing)) continue;
      if (existing.enabled === false) {
        // The tool declared it, so the host turns it on again; a person who wants it off deletes the entry.
        next[entry.name] = { ...existing, enabled: true };
        enabled.push(entry.name);
      }
    }
  }

  return { next, added, enabled, keptOff };
}
