# 面板工具开发手册

> 后续开发面板工具以此为准：每个工具都是独立工程，不需要基于 OpenMausBot 二次开发。
> 本文件记录创建、开发、构建、导入、升级与验证的完整流程。

## 1. 每个新工具只生成一次

在 `F:\project\OpenMausBot` 根目录执行：

```sh
node --experimental-strip-types scripts/media-team/create-panel-tool.ts \
  --id lead-inspector \
  --dir F:\tools\lead-inspector \
  --name 线索洞察 \
  --capability lead-insight
```

参数含义：

| 参数 | 含义 |
|---|---|
| `--id` | 工具唯一标识，小写 kebab-case；同 id 用于后续升级 |
| `--dir` | 独立工程目录，可在任意位置，不必在主项目内 |
| `--name` | 主应用中显示的工具名与 tab 名 |
| `--capability` | 声明给助手的能力标识，用于系统提示词与能力字典 |

生成的目录同时包含 `README.md`（快速开始）、`DEVELOPMENT.md`（完整开发手册）、`AGENTS.md`（AI 开发必读）和 **`UI.md`（所有界面必须遵循的 OpenMausBot UI 手册）**，脱离主项目后也能查阅。

`src/ui-tokens.css` 提供与手册一致的深色/浅色主题、字体、间距、按钮、表单、卡片、表格和弹窗基线。React 工具在业务样式前引入它（Vite 会合入构建后的 `panel.css`）；iframe 工具把它加载在自己的 Web UI 业务样式之前。

**生成命令只用于创建新工程。同一工具后续迭代不要重复执行，否则会覆盖目录中的自定义代码。**

## 2. 在独立工程中开发

```sh
cd F:\tools\lead-inspector
pnpm install
pnpm dev
```

打开终端显示的本地预览地址，日常主要修改：

| 文件 | 用途 |
|---|---|
| `src/panel.tsx` | 工具界面、交互、数据请求 |
| `src/panel.css` | 工具样式 |
| `manifest.json` | 工具元数据、能力、入口、样式、版本 |
| `src/dev.tsx` | 仅用于独立预览的 mock 数据，不打入正式工具包 |

类型检查：

```sh
pnpm typecheck
```

**后续开发只修改这个独立工程，不需要回到 OpenMausBot 改代码。**

## 3. 构建可导入的 zip

在独立工程目录执行：

```sh
pnpm build
```

产物：

```text
release/lead-inspector-0.1.0.zip
```

也可以在主项目根目录构建同一个独立工程：

```sh
node --experimental-strip-types scripts/media-team/build-panel-tool.ts \
  --dir F:\tools\lead-inspector
```

这条命令不会把工具源码复制进主项目。

## 4. 导入并分配给助手

1. 打开「设置 → 面板工具」。
2. 点右上角「导入工具」，选择构建出的 zip。
3. 点该工具后面的「助手配置」。
4. 勾选需要这个能力的助手，点「应用」。

应用后：

- 对应助手的屏幕面板出现工具 tab；
- 该助手的系统提示词同步声明工具能力；
- 其他助手可以通过 `list_capabilities` 查到这项能力，并用 `coordinate_bots` 请求协助。

React 型工具导入后不再需要运行独立预览服务。`webUrl` 型工具则需要它自己的 Web 服务持续运行。

## 5. 后续升级

修改独立工程代码，并把 `manifest.json` 中的 `version` 升级，例如 `0.1.0` → `0.2.0`，然后：

```sh
pnpm build
```

再次导入**同 id** 的 zip：

- 原子替换旧版本；
- 既有助手分配保持不变；
- ESM 和样式按 `codeHash` 刷新；
- 不需要重新执行 `create-panel-tool.ts`。

## 6. 两种工具入口

| 类型 | 用法 |
|---|---|
| React 型 | 默认 `entry: "panel.js"`，主应用按需加载独立 React 组件 |
| iframe 型 | `manifest.json` 填 `webUrl`，直接嵌入工具已有的 Web UI |

React 型组件默认导出，接收：

```ts
interface PanelToolProps {
  bot: Bot;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  t: (key: string, params?: Record<string, string | number>) => string;
  dispatch: (action: unknown) => void;
  model?: {
    generate(input: { prompt: string; system?: string; signal?: AbortSignal }): Promise<{
      text: string;
      model: { instanceId: string; model: string };
    }>;
  };
}
```

React、ReactDOM、Lucide 通过主应用的 `/panel-tools/runtime.js` 共享，不能打入第二份 React。
需要样式时在 `manifest.json` 声明：

```json
"styles": ["panel.css"]
```

## 7. 使用当前 AI 员工的大模型

工具不需要再单独配置模型厂商、Base URL 或 API Key。需要模型能力时，在 `manifest.json` 显式声明：

```json
"hostCapabilities": ["model"]
```

没有这项声明时，React 工具的 `model` 为 `undefined`，iframe 请求和服务端接口都会拒绝调用。服务端还会检查
工具是否已分配给当前助手，以及调用者是否有权使用该助手。模型始终由宿主选择：当前会话有单独模型时使用当前会话，
否则使用助手默认模型。工具不能通过请求指定其他助手、引擎或模型。

### React 型工具

```tsx
export default function Panel({ model }: PanelToolProps) {
  const [answer, setAnswer] = useState("");
  const run = async () => {
    if (!model) throw new Error("请在 manifest.json 声明 hostCapabilities: [\"model\"]");
    const result = await model.generate({
      system: "你是 GEO 分析器。只输出符合要求的 JSON。",
      prompt: "分析这个页面的 GEO 质量：……",
    });
    setAnswer(result.text);
    console.log("实际使用", result.model);
  };
  return <button type="button" onClick={run}>开始诊断</button>;
}
```

这是一次的、无工具的文本生成调用，不会启动一段助手聊天，也不会把面板内容写进对话。主应用负责预算检查、
用量记账、120 秒超时和页面断连取消；模型凭证只留在服务端。

### iframe 型工具（GEOFlow 等）

将 [`iframe-model-client.js`](./iframe-model-client.js) 复制进工具自己的前端源码并打包，然后在 Web UI 中调用：

```js
import { generateWithBotModel } from "./iframe-model-client.js";

const { text, model } = await generateWithBotModel({
  system: "你是 GEO 分析器。只输出符合要求的 JSON。",
  prompt: pageContent,
});
```

GEOFlow 的按钮或服务端任务入口只需要把待分析文本交给这个函数，再把 `text` 交给现有结果解析与展示流程。
iframe 不接触主应用登录态：它通过 `postMessage` 请求宿主，宿主校验 iframe 的实际源、`window`、工具权限和助手分配后
代发请求，结果只回发给同一个 iframe 源。

## 8. 主应用侧验证

只有修改主应用的加载、安装或管理机制时才需要执行这些检查：

```sh
pnpm typecheck
pnpm lint
pnpm build

pnpm exec vitest run \
  server/panel-tool-package.test.ts \
  server/panel-tools.test.ts \
  src/panel-tools/zip.test.ts \
  scripts/testing/panel-tools.e2e.test.ts
```

e2e 使用 `launchVerificationServer()` 的临时数据目录，覆盖导入、分配、能力字典、系统提示词、同 id 升级、ESM MIME 与路径穿越拒绝。

更完整的验证说明见 [`panel-tools.md`](../verification/panel-tools.md)。
