# 正式发布前配置清单

> 本清单是「胡扯 AI」fork 从**开发态**切换到**正式发布态**时，需要逐一核对与配置的事项。
> 每一项都标注了精确文件位置和当前状态。发布前逐条勾选，别漏。
> 本文档由 `DEVELOPMENT.md` 引用，与 `AGENTS.md` 一起是必读开发规范。

---

## 1. 品牌与商标（必须，法律风险）

Apache 2.0 不授权商标，OpenMausBot / MausBot 名称与吉祥物是 Supamaus 的商标，**二次分发必须换名**。

| 事项 | 文件 | 当前状态 |
|---|---|---|
| 产品名 | `src/lib/brand.ts` → `PRODUCT_NAME` / `DEFAULT_BRAND.name` | ✅ 已改 `HC Bot` |
| 应用 ID | `electron-builder.yml` → `appId: com.hcbot.app` | ✅ 已改 |
| 打包名 | `electron-builder.yml` → `productName` / `artifactName`（含 dmg/nsis 段） | ✅ 已改 `HC Bot`（产物文件名用 `HCBot-*`，不带空格） |
| URL scheme | `electron-builder.yml` → `protocols.schemes: [openmausbot]` | ⏸️ **保留 `openmausbot`**（协议名，牵涉 37 文件含 vendor，改了会断握手，见下注） |
| npm 包名 | `package.json` → `name` / `desktopName` / `author` | ✅ 已改 `hcbot` |
| 吉祥物图片 | `build/` 目录（.png / .svg） | ❌ 未替换 |
| macOS 语音/录音子应用 | `electron-builder.yml` → `OpenMausBot Speech.app` / `OpenMausBot Recorder.app`（真实资源目录，需连带重命名） | ❌ 待改 |
| macOS 权限描述文案 | `electron-builder.yml` → `NSMicrophoneUsageDescription` 等 5 处 "OpenMausBot uses…" | ❌ 待改 |
| Linux 可执行名/vendor/apparmor | `electron-builder.yml` → `executableName: openmausbot`、`vendor: OpenMausBot`、`linux-openmausbot-browser.apparmor` | ❌ 待改 |
| 许可证文件命名 | `electron-builder.yml` → `licenses/OpenMausBot-LICENSE.txt` / `NOTICE.txt`（打包时生成） | ❌ 待改 |

**品牌名**：`HC Bot`（人类可读处带空格；文件/协议级标识用 `HCBot` / `hcbot`），中文「胡扯 AI」。
GitHub 仓库名当前仍为 `GabBot`（publish repo 与 package.json 的 homepage/repository 暂指向真名）；若在 GitHub 上改名，需同步改 `electron-builder.yml` publish.repo 与 `package.json` 两处 URL（GitHub 会自动重定向旧名，但发布配置以真名为准）。

> **注：URL scheme `openmausbot://` 为什么保留**——它是协议级标识，散落在 37 个文件里（含第三方 vendor `electron-updater.cjs`、`app === "openmausbot"` 的握手校验、deep link 前缀等）。改名会导致客户端/服务端握手失败、deep link 失效，且 rebase 冲突爆炸。产品显示名用 HC Bot，协议名保持 openmausbot 兼容，是代价最低的方案。

---

## 2. 内置模型

| 事项 | 文件 | 当前状态 |
|---|---|---|
| 模型 URL | `server/instance-fleets.ts` → `openaiCompat.config.url` | ⚠️ 写死 `http://127.0.0.1:3065/v1`（本机），发布前改成真实服务地址 |
| 模型名 | 同上 `config.model` | ✅ `DeepSeek-V4.1-Flash` |
| 显示名 | 同上 `displayName` | ✅ `胡扯 AI` |
| 图标 | 同上 `icon.preset` | ✅ `deepseek` |

**发布前必做**：把 URL 从写死的本机地址，改为**环境变量注入**（如 `OPENAI_COMPAT_URL`），否则用户机器上没有 3065 服务会连不上。

---

## 3. API Key 安全

| 事项 | 机制 | 当前状态 |
|---|---|---|
| Key 注入 | 环境变量 `OPENAI_COMPAT_API_KEY`，由 `server/config.ts` → `loadConfig()` 读取 | ✅ 开发态已用环境变量，未进代码仓库 |

**发布前必做**：
- Key 只放**服务器端环境变量**，绝不硬编码进代码，绝不下发到客户端。
- 当前 key `sk-a2a-...` 是临时/本机 key，正式发布前换生产 key。

---

## 4. 隐藏的 UI 入口

| 事项 | 文件 | 当前状态 |
|---|---|---|
| 隐藏「模型引擎」入口 | `src/components/SettingsModal.tsx` → `availableSections` 过滤 `engines` | ✅ 已隐藏 |
| 隐藏「API keys」入口 | 同上，过滤 `connections` | ✅ 已隐藏 |
| 锁定模型切换（可选） | 聊天输入框附近的 `ModelPicker` 组件 | ⏳ 待定：是否只允许用 DeepSeek 一个模型、不给切换 |
| 吉祥物造型改 H | `scripts/mascot-bodies/builders.ts`（新增 `buildH` 形状）→ `pnpm gen:bodies` 烘焙 | ⏳ 进行中：验证 H 能否容纳表情脸 |

---

## 4b. 吉祥物 H 造型（进行中）

- 吉祥物 = 身体形状 + 表情脸（眼睛+嘴），body 是 SVG path，源在 `scripts/mascot-bodies/builders.ts`，烘焙产物 `shared/mascot-bodies.ts`（生成文件，勿手改）。
- **直接改不用作图**：加一个 `buildH()` 函数（画 H 的 cubic path），跑 `pnpm gen:bodies`。
- **硬约束**：生成器强制「25 种表情都不许被 H 形状裁切」，否则非零退出。H 两竖杠窄、只有横杠能放脸，脸会被缩放。当前验证中。
| 吉祥物造型改 H | `scripts/mascot-bodies/builders.ts`（新增 H 形状）→ `pnpm gen:bodies` 烘焙 | ⏳ 进行中：验证 H 能否容纳表情脸 |

---

## 4b. 吉祥物 H 造型（进行中）

- 吉祥物 = 身体形状 + 表情脸（眼睛+嘴），body 是 SVG path，定义在 `scripts/mascot-bodies/builders.ts`，烘焙产物 `shared/mascot-bodies.ts`（生成文件，勿手改）。
- H 造型的难点：H 两竖杠窄、只有横杠能放脸，生成器强制「25 种表情都不许裁切」，脸可能塞不下或太小。
- 方案：新增 `h` body（id="h"），或替换默认 `cursor`（箭头）。见开发对话。

---

## 5. 自动更新源

| 事项 | 文件 | 当前状态 |
|---|---|---|
| 更新源 owner/repo | `electron-builder.yml` → `publish.owner: milind-soni` / `repo: OpenMausBot` | ❌ 还指向官方仓库 |

**发布前必做**：改成自己的 GitHub 仓库，或关掉自动更新。否则用户会被官方版本覆盖。

---

## 6. enterprise 目录（open-core）

`enterprise/` 是 source-available，生产环境跑企业功能需要商业 license。

| 选项 | 做法 |
|---|---|
| 纯 OSS 发布 | 删除 `enterprise/` 目录即可（server 报 `{"edition":"oss"}`） |
| 保留企业功能 | 需向 Supamaus 申请 license key |

---

## 7. 打包

```bash
pnpm package:win     # Windows: installer + ZIP
pnpm package:mac     # macOS: DMG + ZIP（需 Swift/Xcode）
pnpm package:linux   # Ubuntu: .deb + AppImage
```

打包前先完成第 1、5 节的品牌名和更新源修改。产物在 `release/` 目录。

打包会连带处理第 8 节的浏览器引擎，务必核对。

---

## 8. 打包必须自带浏览器引擎（否则用户用不了浏览器）

bot 的浏览器是一个独立的 Chromium，不是用户电脑上的 Edge/Chrome。**它必须被打进安装包**：用户装完即用，不需要联网，也不需要代理。

### 机制

```
pnpm package:win
  └─ package:prepare
       └─ pnpm build:browser          # 下载 + 校验 vendor 归档
            └─ dist-native/browser/win32-x64
                 └─ electron-builder 复制到 resources/browser-engine
```

| 组件 | 版本（钉死） | 大小 |
|---|---|---|
| `agent-browser` 引擎 | 0.36.0-omb.1 | 13 MB |
| `chrome-headless-shell` | 153.0.8010.47 | 120 MB |

运行时 `server/browser-engine.ts` 会优先找这个内置包；找到就直接用，日志打印 `agent-browser: the bundled browser is ready; no download needed`。

### 打包后必须核对

安装包解开后，`resources/browser-engine/` 里必须同时存在：

- `manifest.json`
- `agent-browser.exe`（macOS/Linux 无 `.exe`）
- `chrome-headless-shell-*/chrome-headless-shell.exe`

缺任意一个，包就是坏的——用户第一次用浏览器功能时会去网上下载，国内没代理直接 `fetch failed`（开发时已经踩过这个坑）。

### 打包机的前置条件

`build:browser` 要访问两个境外地址：GitHub Releases 和 `storage.googleapis.com`。**打包机必须有可用网络**，需要代理时：

```powershell
$env:HTTPS_PROXY='http://127.0.0.1:6789'
$env:HTTP_PROXY='http://127.0.0.1:6789'
$env:NODE_USE_ENV_PROXY='1'   # 关键：Node 的 fetch 默认不读代理变量
pnpm package:win
```

`NODE_USE_ENV_PROXY` 漏了会报 `fetch failed`，而且报错里看不出是代理问题。

### 体积影响

安装包增大约 130–160 MB（压缩后），用户安装后磁盘占用约 700 MB（含 Chromium 完整包、headless shell、ffmpeg）。这是刻意取舍：换来"装完即用、无需联网"。

### 相关文件

| 关注点 | 位置 |
|---|---|
| 归档清单与 sha256 钉死 | `server/browser-bundle-release.ts` |
| 下载/校验/落盘 | `scripts/prepare-browser.mjs` |
| 运行时查找顺序 | `server/browser-engine.ts`（`resolveAgentBrowserBinary`） |
| 打进安装包的映射 | `electron-builder.yml`（`dist-native/browser/<target>` → `browser-engine`） |
| 完整说明 | `docs/browser-packaging.md` |

