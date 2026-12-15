// 胡扯AI 定制：面板工具的本地服务托管。
//
// 面板工具常常是「一个面板 + 一个本地服务」：项目中枢要 127.0.0.1:8791，采集要 8790，GEOFlow 要 18080。
// 这些服务以前要人先到工程目录里 pnpm serve，客户端一装就只看到「项目服务没有响应」。
// 现在由工具自己在 manifest.json 的 services 里声明怎么启动，宿主在启动后按声明拉起、探活、崩了重试、
// 退出时收掉。宿主代码里没有第二个地方知道这些服务的路径。
import { closeSync, existsSync, mkdirSync, openSync, renameSync, statSync, writeSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { PANEL_TOOLS_DIR, type PanelTool, type PanelToolService } from "./panel-tools.ts";
import { killCliTree, spawnCli } from "./procs.ts";

const DEFAULT_PROBE_INTERVAL_MS = 250;
const DEFAULT_PROBE_TIMEOUT_MS = 2_000;
const STOP_GRACE_MS = 3_000;
/** 一个服务连续失败这么多次就停下来，等人点重试，免得每 30 秒拉起一个必然失败的东西。 */
const MAX_ATTEMPTS = 3;
const LOG_LIMIT_BYTES = 2 * 1024 * 1024;

export type PanelToolServiceStatus = "stopped" | "starting" | "ready" | "failed";

/** 面板工具本地服务的当前状态，供面板、管理接口和日志使用。 */
export interface PanelToolServiceState {
  toolId: string;
  serviceId: string;
  status: PanelToolServiceStatus;
  /** 声明的就绪地址；没有声明时表示只拉起、不探活。 */
  url?: string;
  pid?: number;
  /** 失败原因或就绪超时说明，给界面直接显示。 */
  detail?: string;
  attempts: number;
  startedAt?: number;
  readyAt?: number;
  /** 这个服务的日志文件，本机排查用。 */
  log: string;
}

export interface PanelToolServicesHost {
  /** 按注册表与当前分配，拉起要跑的服务、收掉不该跑的。 */
  sync(): Promise<void>;
  /** 拉起一个服务；工具或服务没声明时返回 null。 */
  start(toolId: string, serviceId: string): Promise<PanelToolServiceState | null>;
  /** 收掉一个服务；没有这个服务时返回 false。 */
  stop(toolId: string, serviceId: string): Promise<boolean>;
  restart(toolId: string, serviceId: string): Promise<PanelToolServiceState | null>;
  states(): PanelToolServiceState[];
  /** 宿主退出时调用：收掉所有由本进程拉起的服务。 */
  stopAll(): Promise<void>;
}

export interface PanelToolServicesOptions {
  dataDir: string;
  tools: () => readonly PanelTool[];
  /** 正在用的工具 id：分配给某个助手的，加上 defaultEnabled 的。 */
  enabled: () => ReadonlySet<string>;
  /** 宿主自己的地址，作为 OMB_HOST_URL 交给服务，工具不必写死端口。 */
  hostUrl?: string;
  fetch?: typeof globalThis.fetch;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  log?: (line: string) => void;
}

interface Entry {
  toolId: string;
  service: PanelToolService;
  state: PanelToolServiceState;
  child: ChildProcess | null;
  stopping: boolean;
  /** 谁在收这个进程：「stop」是人喊停，「timeout」是就绪超时。收尾时的 exit 不再改判成崩溃。 */
  settling: "stop" | "timeout" | null;
  retryTimer: NodeJS.Timeout | null;
  running: Promise<PanelToolServiceState> | null;
}

const keyOf = (toolId: string, serviceId: string): string => `${toolId}/${serviceId}`;

/** 服务的实际工作目录：相对路径落在工具安装目录里，绝对路径是工具自己的独立工程。 */
export function panelToolServiceDirectory(toolId: string, service: PanelToolService): string {
  const toolDir = join(PANEL_TOOLS_DIR, toolId);
  if (!service.cwd) return toolDir;
  return isAbsolute(service.cwd) ? resolve(service.cwd) : resolve(toolDir, service.cwd);
}

export function createPanelToolServices(options: PanelToolServicesOptions): PanelToolServicesHost {
  const probe = options.fetch ?? globalThis.fetch;
  const probeIntervalMs = options.probeIntervalMs ?? DEFAULT_PROBE_INTERVAL_MS;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const logLine = options.log ?? ((line: string) => console.log(line));
  const entries = new Map<string, Entry>();

  const toolById = (id: string): PanelTool | undefined => options.tools().find((tool) => tool.id === id);

  function entryFor(toolId: string, service: PanelToolService): Entry {
    const key = keyOf(toolId, service.id);
    const existing = entries.get(key);
    if (existing) {
      existing.service = service;
      return existing;
    }
    const entry: Entry = {
      toolId,
      service,
      child: null,
      stopping: false,
      settling: null,
      retryTimer: null,
      running: null,
      state: {
        toolId,
        serviceId: service.id,
        status: "stopped",
        attempts: 0,
        log: join(options.dataDir, "logs", "panel-tools", `${toolId}.${service.id}.log`),
        ...(service.readyUrl ? { url: service.readyUrl } : {}),
      },
    };
    entries.set(key, entry);
    return entry;
  }

  function setState(entry: Entry, patch: Partial<PanelToolServiceState>): PanelToolServiceState {
    entry.state = { ...entry.state, ...patch };
    return entry.state;
  }

  function openLog(path: string): number | null {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (existsSync(path) && statSync(path).size > LOG_LIMIT_BYTES) renameSync(path, `${path}.1`);
      return openSync(path, "a");
    } catch {
      return null;
    }
  }

  async function probeReady(entry: Entry): Promise<boolean> {
    const url = entry.service.readyUrl;
    if (!url) return true;
    try {
      // 任何 HTTP 应答都说明服务已经在监听；具体路由 404 是工具自己的事。
      await probe(url, { signal: AbortSignal.timeout(probeTimeoutMs) });
      return true;
    } catch {
      return false;
    }
  }

  async function waitReady(entry: Entry, child: ChildProcess, timeoutMs: number): Promise<PanelToolServiceState> {
    // 没有探活地址：进程起来了就算就绪，退出由 exit 处理器接管。
    if (!entry.service.readyUrl) {
      return entry.child === child
        ? setState(entry, { status: "ready", readyAt: Date.now(), detail: undefined })
        : entry.state;
    }
    let exited = false;
    const onExit = () => { exited = true; };
    child.once("exit", onExit);
    const gone = () => exited || child.exitCode !== null || child.signalCode !== null;
    try {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (entry.stopping) return entry.state;
        if (gone()) return entry.state;
        if (await probeReady(entry)) return setState(entry, { status: "ready", readyAt: Date.now(), detail: undefined });
        await new Promise((done) => setTimeout(done, probeIntervalMs));
      }
      if (entry.stopping || gone()) return entry.state;
      // 进程还活着却没应答：先收掉，免得半启动的服务一直占着端口。
      entry.settling = "timeout";
      await killChild(entry, child);
      return setState(entry, {
        status: "failed",
        pid: undefined,
        detail: `就绪超时：${entry.service.readyUrl} 在 ${Math.round(timeoutMs / 1000)} 秒内没有应答`,
      });
    } finally {
      child.off("exit", onExit);
    }
  }

  async function killChild(entry: Entry, child: ChildProcess): Promise<void> {
    if (entry.child === child) entry.child = null;
    if (child.exitCode !== null || child.signalCode !== null) return;
    await killCliTree(child, STOP_GRACE_MS).catch(() => false);
  }

  function scheduleRetry(entry: Entry): void {
    if (entry.stopping || entry.retryTimer || entry.state.attempts >= MAX_ATTEMPTS) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.max(0, entry.state.attempts - 1));
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      void startEntry(entry).catch((error) => logLine(`panel tools: ${entry.toolId}/${entry.service.id} retry failed: ${String(error)}`));
    }, delay);
    entry.retryTimer.unref?.();
  }

  async function startEntry(entry: Entry): Promise<PanelToolServiceState> {
    if (entry.running) return entry.running;
    if (entry.child) return entry.state;
    const run = (async () => {
      const tool = toolById(entry.toolId);
      if (!tool) return setState(entry, { status: "failed", detail: "面板工具已不在注册表里" });
      const service = entry.service;
      if (entry.retryTimer) {
        clearTimeout(entry.retryTimer);
        entry.retryTimer = null;
      }
      const cwd = panelToolServiceDirectory(entry.toolId, service);
      if (!existsSync(cwd)) {
        return setState(entry, { status: "failed", detail: `工作目录不存在：${cwd}`, attempts: entry.state.attempts + 1 });
      }
      const logFd = openLog(entry.state.log);
      const writeLog = (chunk: Buffer | string) => {
        if (logFd === null) return;
        try {
          writeSync(logFd, typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        } catch {
          // 日志写不进去不影响服务本身。
        }
      };
      entry.stopping = false;
      entry.settling = null;
      setState(entry, {
        status: "starting",
        attempts: entry.state.attempts + 1,
        startedAt: Date.now(),
        readyAt: undefined,
        detail: undefined,
        pid: undefined,
      });
      writeLog(`\n=== ${new Date().toISOString()} ${entry.toolId}/${service.id}: ${service.command} ${service.args.join(" ")}\n`);
      let child: ChildProcess;
      try {
        child = spawnCli(service.command, service.args, {
          cwd,
          env: {
            ...process.env,
            ...service.env,
            OMB_PANEL_TOOL_ID: entry.toolId,
            OMB_PANEL_TOOL_SERVICE: service.id,
            OMB_DATA_DIR: options.dataDir,
            ...(options.hostUrl ? { OMB_HOST_URL: options.hostUrl } : {}),
          },
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }, "openmausbot");
      } catch (error) {
        if (logFd !== null) closeSync(logFd);
        setState(entry, { status: "failed", detail: error instanceof Error ? error.message : String(error) });
        scheduleRetry(entry);
        return entry.state;
      }
      entry.child = child;
      setState(entry, { pid: child.pid });
      child.stdout?.on("data", writeLog);
      child.stderr?.on("data", writeLog);
      child.once("close", () => {
        if (logFd !== null) try { closeSync(logFd); } catch { /* 已关 */ }
      });
      let settled = false;
      // 就绪等待与服务失败赛跑：命令不存在时 error 事件比探活先到，不能把失败当成就绪。
      let signalFailed: () => void = () => {};
      const failed = new Promise<void>((resolve) => { signalFailed = resolve; });
      const fail = (patch: Partial<PanelToolServiceState>) => {
        const state = setState(entry, patch);
        signalFailed();
        return state;
      };
      child.once("error", (error: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        if (entry.child === child) entry.child = null;
        fail({
          status: "failed",
          pid: undefined,
          detail: error.code === "ENOENT" ? `启动命令不存在：${service.command}` : error.message,
        });
        scheduleRetry(entry);
      });
      child.once("exit", (code, signal) => {
        if (settled) return;
        settled = true;
        if (entry.child === child) entry.child = null;
        // 被我们自己收掉的进程不是崩溃：停就是停，超时的说明由超时那边写。
        if (entry.settling === "stop" || entry.stopping) {
          setState(entry, { status: "stopped", pid: undefined, detail: undefined });
          return;
        }
        if (entry.settling === "timeout") return;
        const how = signal ? `信号 ${signal}` : `退出码 ${code}`;
        fail({ status: "failed", pid: undefined, detail: `服务已退出（${how}），见日志 ${entry.state.log}` });
        scheduleRetry(entry);
      });
      // 没有就绪地址时给进程一个起步窗口：马上死掉的命令不该显示成就绪。
      const startWindow = new Promise<PanelToolServiceState>((done) => {
        setTimeout(() => {
          done(entry.child === child ? setState(entry, { status: "ready", readyAt: Date.now(), detail: undefined }) : entry.state);
        }, 300);
      });
      const ready = await Promise.race([
        failed.then(() => entry.state),
        service.readyUrl ? waitReady(entry, child, service.readyTimeoutMs) : startWindow,
      ]);
      if (ready.status === "ready") logLine(`panel tools: ${entry.toolId}/${entry.service.id} ready${service.readyUrl ? ` at ${service.readyUrl}` : ""}`);
      else if (ready.status === "failed") logLine(`panel tools: ${entry.toolId}/${entry.service.id} failed: ${ready.detail ?? ""}`);
      return ready;
    })();
    entry.running = run;
    try {
      return await run;
    } finally {
      entry.running = null;
    }
  }

  async function stopEntry(entry: Entry): Promise<boolean> {
    entry.stopping = true;
    entry.settling = "stop";
    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    const child = entry.child;
    entry.child = null;
    if (child) await killChild(entry, child);
    setState(entry, { status: "stopped", pid: undefined, detail: undefined, readyAt: undefined });
    return true;
  }

  return {
    states() {
      return [...entries.values()].map((entry) => ({ ...entry.state }));
    },

    async start(toolId, serviceId) {
      const tool = toolById(toolId);
      const service = tool?.services?.find((one) => one.id === serviceId);
      if (!tool || !service) return null;
      return startEntry(entryFor(tool.id, service));
    },

    async stop(toolId, serviceId) {
      const entry = entries.get(keyOf(toolId, serviceId));
      if (!entry) return false;
      return stopEntry(entry);
    },

    async restart(toolId, serviceId) {
      const tool = toolById(toolId);
      const service = tool?.services?.find((one) => one.id === serviceId);
      if (!tool || !service) return null;
      const entry = entryFor(tool.id, service);
      await stopEntry(entry);
      return startEntry(entry);
    },

    async sync() {
      const wanted = new Map<string, { tool: PanelTool; service: PanelToolService }>();
      const enabled = options.enabled();
      for (const tool of options.tools()) {
        if (!enabled.has(tool.id) && !tool.defaultEnabled) continue;
        for (const service of tool.services ?? []) {
          if (!service.autoStart) continue;
          wanted.set(keyOf(tool.id, service.id), { tool, service });
        }
      }
      const work: Promise<unknown>[] = [];
      for (const [key, { tool, service }] of wanted) {
        if (entries.get(key)?.child) continue;
        work.push(startEntry(entryFor(tool.id, service)));
      }
      for (const [key, entry] of entries) {
        if (wanted.has(key) || !entry.child) continue;
        work.push(stopEntry(entry));
      }
      await Promise.allSettled(work);
    },

    async stopAll() {
      await Promise.allSettled([...entries.values()].map((entry) => stopEntry(entry)));
    },
  };
}
