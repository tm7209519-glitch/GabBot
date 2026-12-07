// 独立面板工具共享运行时：单文件打包，产物供导入的工具包通过固定 URL 复用。
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../src/panel-tools/runtime.ts", import.meta.url));
const outfile = fileURLToPath(new URL("../dist/panel-tools/runtime.js", import.meta.url));

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome130"],
  minify: true,
  sourcemap: false,
  legalComments: "inline",
});
console.log(`panel tool runtime: ${outfile}`);
