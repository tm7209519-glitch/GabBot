// 胡扯AI 定制：面板工具（Panel Tool）前端注册、运行时共享与按需加载。
//
// 工具包可独立开发，React 与 UI 依赖 external 到 /panel-tools/runtime.js，
// 主应用只提供渲染槽位、bot 上下文和 API；工具包不 import 主应用源码。
import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";

import { api } from "@/state/api";
import { t } from "@/lib/i18n";
import { SITE_FRAME_SANDBOX } from "@/lib/published-apps";
import type { Bot } from "@/state/store";
import type { StoreActions } from "@/state/store-context";
import { PANEL_TOOL_MODEL_REQUEST, PANEL_TOOL_MODEL_RESPONSE } from "../../shared/panel-tool-model";
import { PANEL_TOOL_THEME_CHANGED, PANEL_TOOL_THEME_READY, panelToolThemeSnapshot } from "../../shared/panel-tool-theme";
import { panelToolModelFor, type PanelToolModel } from "./model";

/** 面板工具的运行时描述（来自 GET /api/panel-tools）。 */
export interface PanelToolMeta {
  id: string;
  name: string;
  version: string;
  description: string;
  capabilities: string[];
  entry: string;
  /** iframe 型入口：嵌入该工具自己的 Web UI（如 http://127.0.0.1:8790）。 */
  webUrl?: string;
  /** 独立样式表，由打包器与 manifest 一起提供。 */
  styles?: string[];
  /** 每次导入重新计算；升级后强制浏览器加载新 ESM bundle。 */
  codeHash?: string;
  position: "before-computer";
  defaultEnabled: boolean;
  hostCapabilities?: Array<"model">;
}

/** 面板工具组件的 props（主应用注入的能力）。 */
export interface PanelToolProps {
  bot: Bot;
  api: typeof api;
  t: typeof t;
  dispatch: StoreActions["dispatch"];
  /** Present only when the manifest declares hostCapabilities: ["model"]. */
  model?: PanelToolModel;
}

/** 面板工具入口：默认导出组件。 */
export type PanelToolComponent = ComponentType<PanelToolProps>;

/** 面板工具 bundle 的加载器：返回 entry 文件的动态 import。 */
export type PanelToolLoader = (tool: PanelToolMeta) => Promise<{ default: PanelToolComponent }>;

let loader: PanelToolLoader | null = null;

/** 测试或宿主自定义加载器；默认走安装目录的受控 ESM 资源路由。 */
export function setPanelToolLoader(next: PanelToolLoader | null): void {
  loader = next;
}

/** 从服务器获取面板工具元数据。 */
export async function loadPanelToolMeta(): Promise<PanelToolMeta[]> {
  const { tools } = await api<{ tools: PanelToolMeta[] }>("/api/panel-tools");
  for (const tool of tools) metaCache.set(tool.id, tool);
  return tools;
}

/** 面板工具组件缓存，避免重复 import；codeHash 变化即重新加载。 */
const cache = new Map<string, { codeHash?: string; component: PanelToolComponent }>();
const metaCache = new Map<string, PanelToolMeta>();

async function resolveComponent(id: string): Promise<{ default: PanelToolComponent }> {
  const tool = metaCache.get(id);
  if (!tool) throw new Error(`面板工具 ${id} 未注册`);
  const cached = cache.get(id);
  if (cached && cached.codeHash === tool.codeHash) return { default: cached.component };
  const module = await (loader ?? defaultLoader)(tool);
  if (typeof module.default !== "function") throw new Error(`面板工具 ${id} 没有默认导出 React 组件`);
  cache.set(id, { codeHash: tool.codeHash, component: module.default });
  return module;
}

/** 默认加载器：import() 的参数是运行时 URL，Vite 不将其打入主应用 bundle。 */
async function defaultLoader(tool: PanelToolMeta): Promise<{ default: PanelToolComponent }> {
  const version = encodeURIComponent(tool.codeHash ?? tool.version);
  for (const style of tool.styles ?? []) {
    const href = `/api/panel-tools/${encodeURIComponent(tool.id)}/assets/${encodeURIComponent(style)}?v=${version}`;
    if (document.querySelector(`link[data-panel-tool="${CSS.escape(tool.id)}"][href="${CSS.escape(href)}"]`)) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.panelTool = tool.id;
    document.head.append(link);
  }
  const url = `/api/panel-tools/${encodeURIComponent(tool.id)}/assets/${encodeURIComponent(tool.entry)}?v=${version}`;
  return import(/* @vite-ignore */ url) as Promise<{ default: PanelToolComponent }>;
}

class PanelToolErrorBoundary extends Component<{ children: ReactNode; name: string }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="flex flex-col gap-2 rounded-xl border border-danger/30 bg-danger/10 p-4 text-[13px] text-danger" role="alert">
          <span className="font-medium">{this.props.name} 加载失败</span>
          <span>{this.state.error}</span>
        </div>
      );
    }
    return this.props.children;
  }
}

/** 面板工具的 tab 渲染组件：按 id 懒加载；有 webUrl 时直接 iframe 嵌入工具自己的 Web UI。 */
export function PanelToolTab({ id, bot, dispatch }: { id: string; bot: Bot; dispatch: StoreActions["dispatch"] }) {
  const tool = usePanelTool(id);
  // 所有 hooks 必须在任何条件 return 之前调用；codeHash 变更时重建懒组件以显示升级后的版本。
  const Component = useMemo(() => lazy(() => resolveComponent(id)), [id, tool?.codeHash]);
  const model = useMemo(() => tool?.hostCapabilities?.includes("model") ? panelToolModelFor(bot, id, api) : undefined, [bot, id, tool?.hostCapabilities]);
  if (tool?.webUrl) return <PanelToolIframe id={id} url={tool.webUrl} model={model} />;
  return (
    <PanelToolErrorBoundary name={tool?.name ?? id}>
      <Suspense fallback={<div className="text-[13px] text-ink-tertiary">{t("common.checking")}</div>}>
        <Component bot={bot} api={api} t={t} dispatch={dispatch} model={model} />
      </Suspense>
    </PanelToolErrorBoundary>
  );
}

let metaCachePromise: Promise<PanelToolMeta[]> | null = null;

function refreshMetaCache(): Promise<PanelToolMeta[]> {
  metaCachePromise ??= loadPanelToolMeta().finally(() => { metaCachePromise = null; });
  return metaCachePromise;
}

/** 读取单个面板工具元数据（含 webUrl 与 codeHash）。 */
export function usePanelTool(id: string): PanelToolMeta | undefined {
  const [tools, setTools] = useState<PanelToolMeta[]>(() => [...metaCache.values()]);
  useEffect(() => {
    let cancelled = false;
    void refreshMetaCache().then((list) => { if (!cancelled) setTools(list); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return tools.find((tool) => tool.id === id) ?? metaCache.get(id);
}

/** iframe 型面板工具：嵌入工具自己的 Web UI，sandbox + 无 referrer（复用现有 SITE_FRAME_SANDBOX）。 */
function PanelToolIframe({ id, url, model }: { id: string; url: string; model?: PanelToolModel }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [reloads, setReloads] = useState(0);
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  useEffect(() => {
    setStatus("loading");
    const timer = setTimeout(() => setStatus((current) => (current === "loading" ? "failed" : current)), 10_000);
    return () => clearTimeout(timer);
  }, [url, reloads]);
  useEffect(() => {
    const origin = new URL(url).origin;
    const sendTheme = () => {
      frameRef.current?.contentWindow?.postMessage({
        type: PANEL_TOOL_THEME_CHANGED,
        ...panelToolThemeSnapshot(),
      }, origin);
    };
    const onReady = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== origin) return;
      if (event.data?.type === PANEL_TOOL_THEME_READY) sendTheme();
    };
    const observer = new MutationObserver(sendTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-skin", "data-reduced-motion"] });
    window.addEventListener("message", onReady);
    sendTheme();
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onReady);
    };
  }, [url, status]);
  useEffect(() => {
    const origin = new URL(url).origin;
    const onMessage = async (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== origin) return;
      const data = event.data as { type?: unknown; requestId?: unknown; prompt?: unknown; system?: unknown } | null;
      if (data?.type !== PANEL_TOOL_MODEL_REQUEST || typeof data.requestId !== "string" || !data.requestId) return;
      const respond = (body: Record<string, unknown>) => frameRef.current?.contentWindow?.postMessage({
        type: PANEL_TOOL_MODEL_RESPONSE, requestId: data.requestId, ...body,
      }, origin);
      if (!model || typeof data.prompt !== "string" || !data.prompt.trim() || data.prompt.length > 64_000
        || (data.system !== undefined && (typeof data.system !== "string" || data.system.length > 16_000))) {
        respond({ ok: false, error: "invalid or undeclared panel tool model request" });
        return;
      }
      try {
        const result = await model.generate({ prompt: data.prompt, ...(typeof data.system === "string" ? { system: data.system } : {}) });
        if (event.source === frameRef.current?.contentWindow) respond({ ok: true, ...result });
      } catch (error) {
        respond({ ok: false, error: error instanceof Error ? error.message : "panel tool model call failed" });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [url, model]);
  if (status === "failed") {
    return (
      <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-[13px] text-ink-secondary">{t("webPanels.page.cantEmbed")}</p>
        <button type="button" className="ui-button" onClick={() => setReloads((n) => n + 1)}>
          {t("webPanels.page.reload")}
        </button>
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      key={`${id}:${reloads}`}
      src={url}
      title={id}
      sandbox={SITE_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      onLoad={() => setStatus("loaded")}
      onError={() => setStatus("failed")}
      className="min-h-0 w-full flex-1 border-0 bg-app"
    />
  );
}
