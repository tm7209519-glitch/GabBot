# AI 开发工具必读

这是一个独立于 OpenMausBot 的面板工具工程。先读 `manifest.json`、`src/panel.tsx`、`DEVELOPMENT.md` 和 **`UI.md`**，再修改代码。不要复制主应用源码，也不要把 React、ReactDOM 或 Lucide 打进工具包。

## UI 强制规范

**所有新页面、重构和 UI 修改必须遵循根目录 `UI.md`。** 它完整规定导航、布局、色彩、字体、间距、圆角、图标、按钮、表单、卡片、表格、弹窗、图片、状态、动效、响应式与可访问性。

- 在入口先引入 `src/ui-tokens.css`，再引入 `src/panel.css`。Vite 会把两者按顺序合入构建出的 `panel.css`，所以 manifest 的 `styles` 保持 `["panel.css"]`。
- 页面根节点使用 `pt-page`；按钮使用 `ui-button` / `ui-button-primary` / `ui-icon-button`；表单和卡片使用手册中的 `pt-*` 类。
- 业务样式不写固定颜色，不自创字体、按钮、控件高度、间距和圆角，不画第二套宿主窗口栏或全屏按钮。
- 深色、浅色、窄面板、键盘、触屏、reduced-motion，以及加载/空/错误/成功状态都要实现和验证。
- 需要新组件时先查 `UI.md` 是否已有模式；新组件必须复用同一 token 和尺寸体系。

## 调用当前 AI 员工的大模型

工具需要大模型时，不要新增模型厂商 SDK，不要增加 API Key、Base URL 等配置，也不要把模型凭证写入前端或 `.env`。直接使用主应用提供的模型宿主能力。

在 `manifest.json` 声明：

```json
"hostCapabilities": ["model"]
```

这项声明默认关闭。加上以后，工具只能使用当前 AI 员工的有效模型：当前会话单独选择过模型时使用当前会话模型，否则使用助手默认模型。工具不能指定其他模型、引擎或助手。

### React 型工具

`src/panel.tsx` 的 `PanelToolProps` 已声明可选的 `model`。调用前检查它存在：

```tsx
if (!model) throw new Error('请在 manifest.json 中声明 "hostCapabilities": ["model"]');

const { text, model: usedModel } = await model.generate({
  system: "你是内容诊断器。只输出 JSON。",
  prompt: content,
  signal: abortController.signal,
});
```

- `text` 是模型文本结果；需要 JSON 时自行做提取、解析和失败处理。
- `usedModel` 是实际使用的 `{ instanceId, model }`，可用于界面状态或日志。
- 调用是一次性、无工具的文本生成，不会启动助手聊天或自动写入对话。
- 长任务按钮要有 pending、错误和取消状态；不要因重复点击重复扣费。
- 独立 `pnpm dev` 预览没有真实助手模型。预览数据放在 `src/dev.tsx`，可在那里注入 mock `model.generate`，不要把 mock 当成真实调用结果。

### iframe 型工具

如果 `manifest.json` 使用 `webUrl`，模型调用通过主应用的受限 `postMessage` 桥。工程根目录已经带有 `iframe-model-client.js`；将它复制或引入工具自己的前端构建：

```js
import { generateWithBotModel } from "../iframe-model-client.js";

const { text, model } = await generateWithBotModel({
  system: "你是 GEO 分析器。只输出 JSON。",
  prompt: pageContent,
});
```

不要改为直接请求主应用 API，不要获取主应用登录态。宿主会校验 iframe 来源、工具声明和助手分配。

### 通用限制

- prompt 最多 64,000 字符，system 最多 16,000 字符。
- 服务端有 120 秒超时、预算检查和用量记账；前端应处理超时与错误。
- 不记录 prompt 中的敏感信息，不把模型凭证或主应用会话信息写入日志。
- 修改能力声明后升级 `manifest.json` 的 `version`，重新 `pnpm build`，再导入同 id 的 zip。

完整说明见 `DEVELOPMENT.md` 的「使用当前 AI 员工的大模型」。
