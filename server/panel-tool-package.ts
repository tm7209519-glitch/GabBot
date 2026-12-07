// 胡扯AI 定制：面板工具包的文本清单、原子安装和只读资源访问。
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { PANEL_TOOLS_DIR, panelToolIdError, validateManifest, type PanelToolManifest } from "./panel-tools.ts";

export const PANEL_TOOL_PACKAGE_LIMITS = {
  files: 32,
  totalBytes: 4 * 1024 * 1024,
  fileBytes: 4 * 1024 * 1024,
  entryBytes: 4 * 1024 * 1024,
  pathBytes: 160,
} as const;

/** 导入请求体上限：解压后的文本以 JSON 传输，转义会让体积略大于原文，留出余量。 */
export const PANEL_TOOL_IMPORT_BODY_LIMIT = 8 * 1024 * 1024;

export interface PanelToolPackageFile {
  path: string;
  text: string;
  bytes: number;
  sha256: string;
}

export interface PanelToolPackage {
  id: string;
  manifest: PanelToolManifest;
  files: PanelToolPackageFile[];
}

export class PanelToolPackageError extends Error {
  readonly status = 400;
}

const SAFE_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TEXT_FILE = /\.(?:css|html|js|json|mjs|svg|txt)$/i;

export function panelToolPackagePathError(path: string): string | null {
  if (!path || Buffer.byteLength(path, "utf8") > PANEL_TOOL_PACKAGE_LIMITS.pathBytes) return "工具包路径为空或过长";
  if (path.includes("\\") || path.includes("\0")) return `工具包路径无效：${path}`;
  const parts = path.split("/");
  if (parts.length > 4 || parts.some((part) => !SAFE_PART.test(part) || part === "." || part === "..")) return `工具包路径无效：${path}`;
  if (!TEXT_FILE.test(path)) return `工具包只允许文本资源：${path}`;
  return null;
}

export function panelToolPackageRoot(): string {
  return resolve(PANEL_TOOLS_DIR);
}

export function panelToolPackageDirectory(id: string): string {
  if (panelToolIdError(id)) throw new PanelToolPackageError("面板工具 id 无效");
  return join(panelToolPackageRoot(), id);
}

export function readPanelToolPackageFile(id: string, relativePath: string): { text: string; contentType: string } | null {
  let root: string;
  try { root = panelToolPackageDirectory(id); } catch { return null; }
  if (panelToolPackagePathError(relativePath)) return null;
  const parts = relativePath.split("/");
  try {
    const rootStats = lstatSync(root);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) return null;
    for (let i = 1; i < parts.length; i++) {
      const directory = join(root, ...parts.slice(0, i));
      const stats = lstatSync(directory);
      if (!stats.isDirectory() || stats.isSymbolicLink()) return null;
    }
    const stats = lstatSync(join(root, ...parts));
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > PANEL_TOOL_PACKAGE_LIMITS.fileBytes) return null;
    const extension = relativePath.slice(relativePath.lastIndexOf(".")).toLowerCase();
    const contentType = extension === ".js" || extension === ".mjs" ? "text/javascript; charset=utf-8"
      : extension === ".css" ? "text/css; charset=utf-8"
        : extension === ".html" ? "text/html; charset=utf-8"
          : extension === ".svg" ? "image/svg+xml"
            : "text/plain; charset=utf-8";
    return { text: readFileSync(join(root, ...parts), "utf8"), contentType };
  } catch {
    return null;
  }
}

export function parsePanelToolPackage(files: ReadonlyMap<string, string>): PanelToolPackage {
  if (files.size > PANEL_TOOL_PACKAGE_LIMITS.files) throw new PanelToolPackageError(`工具包最多包含 ${PANEL_TOOL_PACKAGE_LIMITS.files} 个文件`);
  let total = 0;
  const entries: PanelToolPackageFile[] = [];
  for (const [path, text] of files) {
    const error = panelToolPackagePathError(path);
    if (error) throw new PanelToolPackageError(error);
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > PANEL_TOOL_PACKAGE_LIMITS.fileBytes) throw new PanelToolPackageError(`文件过大：${path}`);
    total += bytes;
    if (total > PANEL_TOOL_PACKAGE_LIMITS.totalBytes) throw new PanelToolPackageError("工具包总大小超过 4 MB");
    entries.push({ path, text, bytes, sha256: createHash("sha256").update(text).digest("hex") });
  }
  const manifestText = files.get("manifest.json");
  if (!manifestText) throw new PanelToolPackageError("工具包根目录缺少 manifest.json");
  let raw: unknown;
  try { raw = JSON.parse(manifestText); } catch { throw new PanelToolPackageError("manifest.json 不是有效 JSON"); }
  const manifestId = raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { id?: unknown }).id === "string"
    ? (raw as { id: string }).id : "";
  if (!manifestId || panelToolIdError(manifestId)) throw new PanelToolPackageError("manifest.json 必须包含合法 id");
  const checked = validateManifest(raw, manifestId);
  if (!checked.ok) throw new PanelToolPackageError(checked.error);
  if (checked.manifest.entry !== basename(checked.manifest.entry)) throw new PanelToolPackageError("入口文件必须位于工具包根目录");
  const entry = entries.find((file) => file.path === checked.manifest.entry);
  if (!entry) throw new PanelToolPackageError(`工具包缺少入口文件：${checked.manifest.entry}`);
  if (entry.bytes > PANEL_TOOL_PACKAGE_LIMITS.entryBytes) throw new PanelToolPackageError("入口 bundle 超过 4 MB");
  if (!/\.m?js$/i.test(entry.path)) throw new PanelToolPackageError("入口文件必须是 JavaScript bundle");
  return { id: checked.id, manifest: checked.manifest, files: entries };
}

export function installPanelToolPackage(pkg: PanelToolPackage): void {
  const root = panelToolPackageRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const rootStats = lstatSync(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) throw new PanelToolPackageError("面板工具安装目录无效");
  const directory = join(root, pkg.id);
  const nonce = createHash("sha256").update(`${pkg.id}:${Date.now()}`).digest("hex").slice(0, 16);
  const staging = join(root, `.${pkg.id}.installing-${nonce}`);
  const backup = join(root, `.${pkg.id}.previous-${nonce}`);
  let previous = false;
  try {
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    for (const file of pkg.files) {
      const target = join(staging, ...file.path.split("/"));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.text, { encoding: "utf8", mode: 0o600 });
    }
    if (!statSync(join(staging, "manifest.json")).isFile() || !statSync(join(staging, pkg.manifest.entry)).isFile()) {
      throw new PanelToolPackageError("安装校验失败");
    }
    try { renameSync(directory, backup); previous = true; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    renameSync(staging, directory);
    if (previous) rmSync(backup, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch (error) {
    rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    if (previous) {
      try { renameSync(backup, directory); } catch { /* 原始错误优先，备份保留用于恢复。 */ }
    }
    throw error;
  }
}

export function panelToolPackageFilesOnDisk(id: string): string[] {
  const directory = panelToolPackageDirectory(id);
  const found: string[] = [];
  const walk = (prefix: string) => {
    for (const name of readdirSync(join(directory, prefix)).sort()) {
      const path = prefix ? `${prefix}/${name}` : name;
      const stats = lstatSync(join(directory, path));
      if (stats.isDirectory() && !stats.isSymbolicLink()) walk(path);
      else if (stats.isFile() && !stats.isSymbolicLink()) found.push(path);
    }
  };
  walk("");
  return found;
}
