# 面板工具：独立开发与导入验证

验证面板工具时使用隔离 fixture，不在正在使用的应用或数据目录里做导入、升级测试。

## 开发一个新工具

日常开发先看主手册：[`scripts/media-team/README.md`](../../scripts/media-team/README.md)。
生成命令只在创建新工具时执行一次；后续独立开发与升级不再执行。

在项目根目录运行：

```sh
node --experimental-strip-types scripts/media-team/create-panel-tool.ts \
  --id lead-inspector --dir F:/tools/lead-inspector --name 线索洞察 --capability lead-insight
```

生成的目录是一个独立工程，可放到任意位置：

```sh
cd F:/tools/lead-inspector
pnpm install
pnpm dev       # 独立浏览器预览
pnpm typecheck
pnpm build     # 产出 release/lead-inspector-<version>.zip
```

主应用根目录也提供构建入口，不修改工具的源码：

```sh
node --experimental-strip-types scripts/media-team/build-panel-tool.ts --dir F:/tools/lead-inspector
```

工具组件默认导出于模板的 `scripts/media-team/panel-tool-template/src/panel.tsx`，接收 `bot`、`api`、`t`、`dispatch`。React、ReactDOM 和 Lucide
通过主应用的 `/panel-tools/runtime.js` 共享，不能打进第二份 React。

## 导入与分配

1. 打开「设置 → 面板工具」。
2. 点「导入工具」，选择构建出的 zip。
3. 点该工具的「助手配置」，勾选助手并应用。

开启后该助手的屏幕面板出现对应 tab；其系统提示词包含工具名称、描述与能力，其他助手可通过
`list_capabilities` 发现该能力。

## 升级

修改 `manifest.json` 的版本，重新构建并导入同 id 的 zip。安装器在 staging 中写完并校验后替换旧目录，
既有助手分配保持不变，客户端按 `codeHash` 重新加载 ESM 与样式。

## 本地服务自动启动

工具在 `manifest.json` 的 `services` 里声明自己的本地服务（命令、参数、工作目录、就绪地址）。宿主要在启动、
导入、分配、删除后按这份声明同步：只拉起正在用的工具，崩溃重试三次，退出时收掉。手工验证：

1. 在一个隔离 fixture 里导入一个声明了 `services` 的工具包，把它分配给某个助手。
2. 重启宿主服务，确认服务的日志行出现在 `~/.openmausbot/logs/panel-tools/<工具>.<服务>.log`。
3. 打开该工具的面板 tab，确认不再出现「服务没有响应」；关掉该服务的进程，确认宿主在退避后把它拉回来。
4. `curl /api/panel-tools/services` 能看到 `starting | ready | failed | stopped`，面板或管理员可
   `POST /api/panel-tools/project-hub/services/http/restart` 手动重试（`start` / `stop` 同理）。
5. 撤回助手分配后再看状态：服务应变成 `stopped`，进程不在。

不要用正在使用的数据目录做这一步；真实工具目录（例如项目中枢的工程目录）放在 `cwd` 里，写死路径只出现在
工具自己的清单里，不出现在宿主代码里。

## 自带 MCP 服务器自动登记

工具在 `manifest.json` 的 `mcpEntries` 里写清启动方式，宿主要在启动与导入后把缺的条目补进
`config.mcpServers` 并启用。验证：

1. 在 `config.mcpServers` 里删掉该工具声明的名字，重启宿主。
2. 日志出现 `panel tools: mcp servers registered — added <名字>`，设置页里该条目 `enabled: true`。
3. 已存在的同名条目不会被覆盖（手填的命令与参数优先）。

## 自动化验证

```sh
pnpm exec vitest run \
  server/panel-tool-package.test.ts \
  server/panel-tools.test.ts \
  server/panel-tool-services.test.ts \
  server/routes/panel-tools-model.test.ts \
  server/routes/panel-tools-services.test.ts \
  src/panel-tools/model.test.ts \
  src/panel-tools/registry.model.test.ts \
  src/panel-tools/zip.test.ts \
  scripts/testing/panel-tools.e2e.test.ts

pnpm typecheck
pnpm build
```

e2e 使用 `launchVerificationServer()` 的临时数据目录和 fake engine，覆盖导入、按助手开启、能力字典、
系统提示词、同 id 升级、ESM 资源 MIME 与路径穿越拒绝。

一个最小真实工具包可以这样生成并构建（目录已被 `.gitignore` 排除）：

```sh
node --experimental-strip-types scripts/media-team/create-panel-tool.ts \
  --id demo-panel --dir .tmp-panel-tools/demo-panel --name 示例面板 --capability demo-capability
node --experimental-strip-types scripts/media-team/build-panel-tool.ts --dir .tmp-panel-tools/demo-panel
```

产物：`.tmp-panel-tools/demo-panel/release/demo-panel-0.1.0.zip`。
