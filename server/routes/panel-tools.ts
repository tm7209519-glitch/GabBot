// 胡扯AI 定制：面板工具管理接口与独立工具包的 ESM 资源入口。
import { z } from "zod";

import { buildCapabilityDictionary, getPanelTool, listPanelTools, panelToolsForBot, removePanelTool, renamePanelTool, upsertPanelTool } from "../panel-tools.ts";
import { installPanelToolPackage, PANEL_TOOL_IMPORT_BODY_LIMIT, parsePanelToolPackage, readPanelToolPackageFile } from "../panel-tool-package.ts";
import type { PanelToolServicesHost, PanelToolServiceState } from "../panel-tool-services.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import type { ModelSelection } from "../../packages/phone-protocol/src/wire.ts";
import type { Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

const importSchema = z.object({
  id: z.string().min(1).max(100),
  manifest: z.record(z.string(), z.unknown()),
  files: z.record(z.string(), z.string()),
}).strict();

export const PANEL_TOOL_MODEL_TIMEOUT_MS = 120_000;

export interface PanelToolModelInput {
  botId: string;
  toolId: string;
  threadId?: string;
  prompt: string;
  system?: string;
  signal: AbortSignal;
}

export type PanelToolModelResult =
  | { ok: true; text: string; model: ModelSelection }
  | { ok: false; status: 403 | 404 | 409 | 503; error: string };

export interface PanelToolRouteDeps {
  store: Pick<Store, "bot" | "bots" | "patchBot">;
  wireBot(bot: { id: string }): unknown;
  mayUse(auth: RequestAuth, botId: string): boolean;
  invokeModel(input: PanelToolModelInput): Promise<PanelToolModelResult>;
  /**
   * 面板工具声明的本地服务：宿主启动后自动拉起，这里给出状态与手动重试。
   * 缺省表示本服务器不管这些服务（例如验证 fixture）。
   */
  services?: Pick<PanelToolServicesHost, "sync" | "start" | "stop" | "restart" | "states">;
  /** 工具清单变了（导入、删除）：宿主据此重登记它声明的 MCP 服务器。 */
  onToolsChanged?: () => void;
}

const modelSchema = z.object({
  prompt: z.string().trim().min(1).max(64_000),
  system: z.string().trim().min(1).max(16_000).optional(),
  threadId: z.string().trim().min(1).max(200).optional(),
}).strict();

export function createPanelToolRoutes(deps: PanelToolRouteDeps): RouteHandler {
  const { store } = deps;
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const admin = ownerOrAdmin(auth);

    if (method === "GET" && path === "/api/panel-tools") {
      return json(res, 200, { tools: listPanelTools() });
    }

    if (method === "GET" && path === "/api/panel-tools/capabilities") {
      return json(res, 200, { capabilities: buildCapabilityDictionary(store.bots) });
    }

    // 面板工具的本地服务状态：面板自己可以据此显示「启动中 / 就绪 / 失败」并给重试按钮。
    if (method === "GET" && path === "/api/panel-tools/services") {
      return json(res, 200, { services: deps.services?.states() ?? [] });
    }

    // 手动启动 / 停止 / 重启某个工具声明的服务。自动启动走宿主启动流程，这里只用于排障与重试。
    const serviceAction = method === "POST"
      ? path.match(/^\/api\/panel-tools\/([a-z0-9]+(?:-[a-z0-9]+)*)\/services\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(start|stop|restart)$/)
      : null;
    if (serviceAction) {
      if (!admin) return json(res, 403, { error: "forbidden: only the owner or an admin may start panel tool services" });
      const host = deps.services;
      if (!host) return json(res, 503, { error: "this server does not run panel tool services" });
      const [, toolId, serviceId, action] = serviceAction as unknown as [string, string, string, "start" | "stop" | "restart"];
      const tool = getPanelTool(toolId);
      if (!tool) return json(res, 404, { error: "no such panel tool" });
      if (!tool.services?.some((service) => service.id === serviceId)) return json(res, 404, { error: "no such panel tool service" });
      const current = (): PanelToolServiceState | null =>
        host.states().find((one) => one.toolId === toolId && one.serviceId === serviceId) ?? null;
      const state = action === "stop"
        ? await host.stop(toolId, serviceId).then(current)
        : action === "restart" ? await host.restart(toolId, serviceId) : await host.start(toolId, serviceId);
      return json(res, 200, { service: state ?? current() });
    }

    // 仅 owner/admin 导入的工具可被加载；不按助手参数返回内容，避免借只读接口枚举文件系统。
    const asset = method === "GET" ? path.match(/^\/api\/panel-tools\/([a-z0-9]+(?:-[a-z0-9]+)*)\/assets\/([A-Za-z0-9._/-]+)$/) : null;
    if (asset) {
      if (!admin) return json(res, 403, { error: "forbidden" });
      const tool = getPanelTool(asset[1]!);
      if (!tool) return json(res, 404, { error: "no such panel tool" });
      const file = readPanelToolPackageFile(tool.id, asset[2]!);
      if (!file) return json(res, 404, { error: "no such panel tool asset" });
      res.statusCode = 200;
      res.setHeader("content-type", file.contentType);
      res.setHeader("cache-control", "private, no-store");
      res.setHeader("x-content-type-options", "nosniff");
      res.end(file.text);
      return;
    }

    if (method === "POST" && path === "/api/panel-tools/import") {
      if (!admin) return json(res, 403, { error: "forbidden: only the owner or an admin may import panel tools" });
      const body = await readBody(req, PANEL_TOOL_IMPORT_BODY_LIMIT).catch((error: unknown) => error);
      if (body instanceof Error) {
        const status = (body as Error & { status?: number }).status ?? 400;
        return json(res, status, {
          error: status === 413
            ? "工具包太大，导入请求超过 8 MB。请检查工具包是否把 React 等依赖打进了 panel.js。"
            : body.message || "import failed",
        });
      }
      const parsed = importSchema.safeParse(body);
      if (!parsed.success) return json(res, 400, { error: "provide id, manifest, and files" });
      try {
        const files = new Map(Object.entries(parsed.data.files));
        const pkg = parsePanelToolPackage(files);
        if (pkg.id !== parsed.data.id) return json(res, 400, { error: "工具包 id 与请求 id 不一致" });
        // 代码签名与压缩包无关，仅依赖本次规范化后的清单和文件内容。
        const { createHash } = await import("node:crypto");
        const hash = createHash("sha256");
        for (const file of [...pkg.files].sort((a, b) => a.path.localeCompare(b.path))) hash.update(`${file.path}\0${file.sha256}\0`);
        const codeHash = hash.digest("hex");
        installPanelToolPackage(pkg);
        try {
          const tool = upsertPanelTool({
            id: pkg.id,
            name: pkg.manifest.name,
            version: pkg.manifest.version,
            description: pkg.manifest.description,
            capabilities: pkg.manifest.capabilities,
            entry: pkg.manifest.entry,
            ...(pkg.manifest.webUrl ? { webUrl: pkg.manifest.webUrl } : {}),
            styles: pkg.manifest.styles,
            mcpServers: pkg.manifest.mcpServers,
            services: pkg.manifest.services,
            hostCapabilities: pkg.manifest.hostCapabilities,
            position: pkg.manifest.position,
            codeHash,
            defaultEnabled: pkg.manifest.defaultEnabled,
            source: `package:${pkg.id}@${pkg.manifest.version}`,
          });
          // 新导入的工具可能声明了本地服务：按当前分配把它拉起来（没有分配就先不动）。
          void deps.services?.sync().catch(() => {});
          deps.onToolsChanged?.();
          return json(res, 201, { tool });
        } catch (error) {
          // 注册失败不报告安装成功；文件仍在受控安装目录，可由下一次导入重试。
          return json(res, 500, { error: error instanceof Error ? error.message : "could not save panel tool registry" });
        }
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : "import failed" });
      }
    }

    const modelCall = method === "POST" ? path.match(/^\/api\/bots\/([\w-]+)\/panel-tools\/([a-z0-9]+(?:-[a-z0-9]+)*)\/model$/) : null;
    if (modelCall) {
      const botId = modelCall[1]!;
      const toolId = modelCall[2]!;
      const bot = store.bot(botId);
      if (!bot || !bot.panelTools?.includes(toolId) || !deps.mayUse(auth, botId)) return json(res, 404, { error: "no such bot panel tool" });
      const tool = getPanelTool(toolId);
      if (!tool) return json(res, 404, { error: "no such panel tool" });
      if (!tool.hostCapabilities?.includes("model")) return json(res, 403, { error: "this panel tool does not declare the model host capability" });
      let raw: unknown;
      try { raw = await readBody(req, 84_000); } catch { return json(res, 400, { error: "invalid panel tool model request" }); }
      const parsed = modelSchema.safeParse(raw);
      if (!parsed.success) return json(res, 400, { error: "provide a non-empty prompt (up to 64000 characters)" });
      const stop = new AbortController();
      const gone = () => { if (!res.writableFinished) stop.abort(); };
      res.once("close", gone);
      try {
        const result = await deps.invokeModel({ botId, toolId, ...parsed.data, signal: stop.signal });
        if (!result.ok) return json(res, result.status, { error: result.error });
        return json(res, 200, { text: result.text, model: result.model });
      } catch (error) {
        if (stop.signal.aborted || res.destroyed) return;
        return json(res, 502, { error: error instanceof Error ? error.message : "panel tool model call failed" });
      } finally {
        res.off("close", gone);
      }
    }

    // 改显示名/描述：id 不变，助手分配与升级关系不受影响。
    if (method === "PATCH" && /^\/api\/panel-tools\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)) {
      if (!admin) return json(res, 403, { error: "forbidden: only the owner or an admin may rename panel tools" });
      const id = path.split("/").pop()!;
      const parsed = z.object({
        name: z.string().optional(),
        description: z.string().optional(),
      }).strict().safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "provide name and/or description" });
      const result = renamePanelTool(id, parsed.data);
      if (!result.ok) return json(res, result.error === "no such panel tool" ? 404 : 400, { error: result.error });
      return json(res, 200, { tool: result.tool });
    }

    if (method === "DELETE" && /^\/api\/panel-tools\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)) {
      if (!admin) return json(res, 403, { error: "forbidden: only the owner or an admin may remove panel tools" });
      const id = path.split("/").pop()!;
      if (!getPanelTool(id)) return json(res, 404, { error: "no such panel tool" });
      removePanelTool(id);
      for (const bot of store.bots) {
        if (bot.panelTools?.includes(id)) store.patchBot(bot.id, { panelTools: bot.panelTools.filter((tool) => tool !== id) });
      }
      const { panelToolPackageDirectory } = await import("../panel-tool-package.ts");
      const { rmSync } = await import("node:fs");
      rmSync(panelToolPackageDirectory(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      // 工具没了，它声明的服务也该收掉。
      void deps.services?.sync().catch(() => {});
      deps.onToolsChanged?.();
      return json(res, 200, { ok: true });
    }

    if (method === "PUT" && /^\/api\/bots\/[\w-]+\/panel-tools$/.test(path)) {
      if (!admin) return json(res, 403, { error: "forbidden: only the owner or an admin may assign panel tools" });
      const botId = path.match(/^\/api\/bots\/([\w-]+)\/panel-tools$/)![1]!;
      if (!store.bot(botId)) return json(res, 404, { error: "no such bot" });
      const parsed = z.object({ panelTools: z.array(z.string()).max(64) }).strict().safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "panelTools must be a list of panel tool ids" });
      const ids = [...new Set(parsed.data.panelTools)];
      const unknown = ids.filter((id) => getPanelTool(id) === null);
      if (unknown.length) return json(res, 400, { error: `unknown panel tool: ${unknown.join(", ")}` });
      store.patchBot(botId, { panelTools: ids });
      // 分配变了意味着「谁在用这个工具」变了：同步它的本地服务。
      void deps.services?.sync().catch(() => {});
      return json(res, 200, { panelTools: ids, tools: panelToolsForBot(ids) });
    }

    return PASS;
  };
}
