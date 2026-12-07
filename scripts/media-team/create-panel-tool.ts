// 从独立模板生成一个可在任意目录开发的面板工具。
// 用法：node --experimental-strip-types scripts/media-team/create-panel-tool.ts --id my-tool --dir F:/tools/my-tool --name 我的工具
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const id = option("id");
if (!id || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error("--id 必须是小写 kebab-case，例如 lead-inspector");
const name = option("name") ?? id;
const capability = option("capability") ?? id;
const directory = resolve(option("dir") ?? join(process.cwd(), id));
if (existsSync(directory) && readdirSync(directory).length) throw new Error(`目标目录非空：${directory}`);

const template = resolve(fileURLToPath(new URL("./panel-tool-template", import.meta.url)));
const replacements: Record<string, string> = {
  __PANEL_TOOL_ID__: id,
  __PANEL_TOOL_NAME__: name,
  __PANEL_TOOL_CAPABILITY__: capability,
};
const textExtensions = new Set([".json", ".ts", ".tsx", ".css", ".html", ".md", ".mjs"]);

function copy(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    const source = join(from, entry);
    const target = join(to, entry);
    if (statSync(source).isDirectory()) copy(source, target);
    else if (textExtensions.has(entry.slice(entry.lastIndexOf(".")))) {
      let text = readFileSync(source, "utf8");
      for (const [key, value] of Object.entries(replacements)) text = text.replaceAll(key, value);
      writeFileSync(target, text, "utf8");
    } else cpSync(source, target);
  }
}
copy(template, directory);
// 主手册随每个独立工程一起落盘，脱离主项目后也能直接查阅。
const handbook = resolve(fileURLToPath(new URL("./README.md", import.meta.url)));
writeFileSync(join(directory, "DEVELOPMENT.md"), readFileSync(handbook, "utf8"), "utf8");
cpSync(resolve(fileURLToPath(new URL("./iframe-model-client.js", import.meta.url))), join(directory, "iframe-model-client.js"));
console.log(JSON.stringify({ ok: true, id, directory, handbook: "DEVELOPMENT.md", next: ["pnpm install", "pnpm dev", "pnpm build"] }, null, 2));
