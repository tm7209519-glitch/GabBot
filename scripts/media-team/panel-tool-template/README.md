# 独立面板工具

这个目录就是独立开发环境，不 import 主应用源码。

**生成新工程只执行一次 `create-panel-tool.ts`；后续开发、构建和升级都只在这个目录进行。**

完整流程见 [`DEVELOPMENT.md`](DEVELOPMENT.md)。**任何 UI 开发或重构必须先遵循 [`UI.md`](UI.md)**；`src/ui-tokens.css` 是随包主题与组件基线。

使用 AI 开发工具时，让它先读本目录的 [`AGENTS.md`](AGENTS.md)；其中包含 UI 强制规范、大模型能力声明、React/iframe 调用方式和预览 mock 约定。

## 开发

```sh
pnpm install
pnpm dev
```

浏览器打开终端显示的本地地址，修改 `src/panel.tsx` 和 `src/panel.css` 预览效果。

## 构建与导入

```sh
pnpm build
```

产物为 `release/<id>-<version>.zip`，包含 `manifest.json`、`panel.js` 和构建出的 CSS。

在主应用打开「设置 → 面板工具 → 导入工具」，选择 zip；再点该工具的「助手配置」，勾选助手并应用。助手右侧屏幕面板会出现此 tab，系统提示词也会同步声明它的能力。

## 升级

修改 `manifest.json` 的 `version`，重新 build 并导入同 id 的 zip。代码和内容更新，既有助手分配保持不变。

## 接口约束

- `src/panel.tsx` 默认导出 React 组件，接收 `bot`、`api`、`t`、`dispatch`，以及声明 `hostCapabilities: ["model"]` 后提供的 `model`。
- React、ReactDOM、Lucide 共享主应用的 `/panel-tools/runtime.js`，不要把这些依赖打进 bundle。
- 工具只能使用 manifest 声明的能力；文件访问走主应用 API，不读取本机任意路径。
- iframe 型工具可填写 `webUrl`，复用工具自己的完整 Web UI。
