// 用主应用已安装的 Vite 构建任意独立目录的面板工具，并复用模板 zip 打包器。
// 用法：node --experimental-strip-types scripts/media-team/build-panel-tool.ts --dir F:/tools/my-tool
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const directory = resolve(option("dir") ?? "");
if (!option("dir") || !existsSync(join(directory, "manifest.json"))) throw new Error("--dir 必须是包含 manifest.json 的独立工具目录");
if (!existsSync(join(directory, "src", "panel.tsx"))) throw new Error("工具目录缺少 src/panel.tsx");
if (!existsSync(join(directory, "scripts", "package.mjs"))) throw new Error("工具目录缺少 scripts/package.mjs，请从 create-panel-tool.ts 模板生成");

const localRequire = createRequire(join(directory, "package.json"));
const vite = await import(pathToFileURL(localRequire.resolve("vite")).href);
const react = (await import(pathToFileURL(localRequire.resolve("@vitejs/plugin-react")).href)).default;
const shared = ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react"];

await vite.build({
  root: directory,
  configFile: false,
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    lib: {
      entry: "src/panel.tsx",
      formats: ["es"],
      fileName: () => "panel.js",
      cssFileName: "panel",
    },
    rollupOptions: {
      external: shared,
      output: {
        paths: (id: string) => shared.includes(id) ? "/panel-tools/runtime.js" : id,
      },
    },
  },
});

execFileSync(process.execPath, [join(directory, "scripts", "package.mjs")], { cwd: directory, stdio: "inherit" });
const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
console.log(JSON.stringify({ ok: true, package: join(directory, "release", `${manifest.id}-${manifest.version}.zip`) }, null, 2));
