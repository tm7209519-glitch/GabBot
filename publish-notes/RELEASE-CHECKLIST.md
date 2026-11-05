# 正式发布前配置清单

> 本清单是「胡扯 AI」fork 从**开发态**切换到**正式发布态**时，需要逐一核对与配置的事项。
> 每一项都标注了精确文件位置和当前状态。发布前逐条勾选，别漏。
> 本文档由 `DEVELOPMENT.md` 引用，与 `AGENTS.md` 一起是必读开发规范。

---

## 1. 品牌与商标（必须，法律风险）

Apache 2.0 不授权商标，OpenMausBot / MausBot 名称与吉祥物是 Supamaus 的商标，**二次分发必须换名**。

| 事项 | 文件 | 当前状态 |
|---|---|---|
| 产品名 | `src/lib/brand.ts` → `PRODUCT_NAME = "MausBot"` | ❌ 还是 MausBot |
| 项目名 | `src/lib/brand.ts` → `DEFAULT_BRAND.name = "OpenMausBot"` | ❌ 未改 |
| 应用 ID | `electron-builder.yml` → `appId: com.openmausbot.app` | ❌ 未改 |
| 打包名 | `electron-builder.yml` → `productName` / `artifactName` | ❌ 未改 |
| URL scheme | `electron-builder.yml` → `protocols.name` / `schemes` | ❌ 未改 |
| npm 包名 | `package.json` → `name` / `desktopName` / `author` | ❌ 未改 |
| 吉祥物图片 | `build/` 目录（.png / .svg） | ❌ 未替换 |

**建议品牌名**：`GabBot`（英文易记），中文「胡扯 AI」。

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
