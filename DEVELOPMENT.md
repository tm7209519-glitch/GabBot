# 二次开发与上游同步要求

> 本仓库是基于 [milind-soni/OpenMausBot](https://github.com/milind-soni/OpenMausBot) 的二次开发 fork。
> 目标：**只改样式与插件、尽量不碰核心，同时持续跟进官方更新**。
> 本文档是每次开发前必读的开发要求。任何改动前先对照第 4 节判断自己该落在哪一层。
>
> 📋 **正式发布前**，请对照 [`publish-notes/RELEASE-CHECKLIST.md`](publish-notes/RELEASE-CHECKLIST.md) 逐条配置（品牌改名、模型 URL、key、更新源等）。

---

## 1. 目标与原则

- 只改「样式」和「插件」，核心代码（server 运行逻辑、驱动、协议）能不动就不动。
- 持续同步官方最新版（upstream），不长期累积与上游的差异。
- 每一处改动都要满足：**改动面最小、可 rebase、不污染上游文件**。

## 2. 关键事实：这个项目已有的官方扩展点

动手前先看这张表——能用官方入口的，绝不 fork。

| 想改的东西 | 官方入口 | 要不要碰核心 |
|---|---|---|
| 插件 / Skill | `OMB_SKILLS_DIR` 环境变量；`~/.claude/skills`（需开启 `claudeUserSkills`）；skill 作者/库机制 | ✅ 零改动 |
| 自定义模型引擎 | `~/.openmausbot/config.json` 的 `instances` | ✅ 零改动 |
| 自定义 MCP | `config.json` 的 MCP 注册 | ✅ 零改动 |
| 用户数据 / 配置 | 全部在 `~/.openmausbot` 目录，不碰仓库 | ✅ 零改动 |
| 皮肤 / 配色 | **无外置机制**，11 个皮肤硬编码在 `src/lib/skins.ts` + `src/styles.css` + `electron/skin-overlay.cjs` 三处 | ❌ 目前只能改源码 |

**结论**：插件需求全部能落到官方外置入口，零 fork。真正需要动源码的只有「样式（皮肤）」这一块。

## 3. Git 拓扑与同步策略

```
upstream/main   ←  只镜像官方 milind-soni/OpenMausBot，永远 clean
      │  (rebase)
    main        ←  集成分支，只接收上游更新，自己不写代码
      │  (切分支)
  feat/xxx      ←  所有实际开发都在 feature 分支上做
```

- `upstream` remote 指向 `https://github.com/milind-soni/OpenMausBot.git`。
- `main` = 纯同步线，`feat/*` = 开发线。一个需求一条分支，做完合回 main。
- 同步用 **rebase**，不用 merge：让自定义改动保持线性，官方更新直接「垫底」，冲突集中处理一次。
- **`git rerere` 已开启**，rebase 时自动重放曾解决过的同类冲突。

## 4. 改动分层（从上到下，能不用就不用）

### L0 — 零改动（优先吃官方）
- 皮肤：先用内置 11 个（midnight / daylight / meadow / pop 等）。
- 插件：走 `OMB_SKILLS_DIR` / `~/.claude/skills`，自定义 skill 放独立目录，**一个字节都不改仓库**。

### L1 — 最小侵入（改样式的主力方案）
- 新皮肤：在 `skins.ts` 的 `SKIN_IDS`、`styles.css`、`skin-overlay.cjs` 三处各加一小段，**各加几行**，冲突面极小。
- 全局样式微调：集中在 `src/styles.css` 末尾的一块「自定义覆盖区」。

### L2 — fork 内新增独立文件
- 自定义 skill / connector 做成独立新文件放进 `skills/`、`connector/`。新文件名官方不会碰，几乎零冲突。

### L3 — 尽量避免的核心改动
- 非改核心不可时，优先**向上游提 PR** 让官方吸收，避免长期维护自己的补丁。

## 5. 同步操作流程（标准步骤）

每次要跟进官方更新时：

```bash
git fetch upstream
git checkout main
git rebase upstream/main          # 有冲突逐个解决，git rerere 会自动重放
# 如果 main rebase 成功了，把原有的 feat/* 分支也 rebase 到新 main：
git checkout feat/xxx
git rebase main                   # 解决冲突后继续
pnpm install                      # 依赖可能变了
pnpm typecheck                    # 或 pnpm build
pnpm test                         # 至少跑冒烟
```

解决冲突时优先检查三个「同步热点」文件：
- `src/lib/skins.ts`
- `src/styles.css`
- `electron/skin-overlay.cjs`

## 6. 红线 / 纪律

1. **不改 `pnpm-lock.yaml` 和 `package.json` 依赖版本**，除非真的需要——这是 rebase 冲突重灾区。
1. **所有核心代码改动必须加「胡扯AI 定制」注释**，标注**改了什么 + 为什么这样改**。上游代码不加注释是本项目的风格（见 `AGENTS.md`），但我们的修改是插入在官方代码里的异质——rebase 冲突时，清晰的注释是唯一能让你快速判断"这行是我改的还是官方改的"的线索。尤其涉及逻辑变更（驱动/协议/排名/配置注入），不光写"胡扯AI定制"，还要写清楚**原因**（如"DeepSeek 端点发 `""` 而非 `null`，需放宽校验"）。这个注释本身也是冲突提示——如果注释所在块被上游改了，你会明确知道要对齐什么。
2. **皮肤三处文件是同步热点**：改动要小、要集中，rebase 时优先看这三处。
3. **`electron-updater` 会拉到官方更新包**：自己 fork 打包时，要么改 update 源，要么关掉自动更新，否则用户会被官方版本覆盖。
4. **商标**：OpenMausBot / MausBot 名称与吉祥物是 Supamaus 的商标，Apache 2.0 不授权商标，二次分发必须换名。
5. **`enterprise/` 目录**是 open-core：源码可看可自建，但生产环境跑企业功能需要商业 license；删掉该目录即为纯 OSS 版。

## 7. 打包与分发

- 官方已发安装包，本 fork 需自行打包：`pnpm package:win` / `pnpm package:mac` / `pnpm package:linux`。
- 打包前先处理第 6 节的 update 源与商标问题。

## 8. 待办 / 决策点

- [ ] 若皮肤改动会持续膨胀，优先投入：**给官方提「外置皮肤 / CSS 注入」PR**，做成后加皮肤永远零冲突。
- [ ] 确认现有插件需求能否 100% 落到 L0（skill / MCP / 自定义引擎）。

## 9. 开发环境与推送（速查）

- **远程仓库**：`upstream` = `milind-soni/OpenMausBot`（官方）；`origin` = `tm7209519-glitch/GabBot`（本 fork）。
- **Git 身份**（本仓库已配置）：`Modelra` / `tm7209519-glitch@users.noreply.github.com`。
- **代理**：本地代理端口 **6789**。推/拉到 GitHub 必须显式走代理——全局 git 配置里的 `127.0.0.1:52468` 和环境变量里的 `51287` 都是死的，不要依赖。

  ```bash
  git -c http.proxy=http://127.0.0.1:6789 -c https.proxy=http://127.0.0.1:6789 push origin <branch>
  git -c http.proxy=http://127.0.0.1:6789 -c https.proxy=http://127.0.0.1:6789 fetch upstream
  ```

- **GitHub connector 只读**：连接后只有读权限，写操作（fork / 建仓 / push_files / 改文件）均 403。推代码必须用本地 git + 代理，不能走 connector。
- **浅克隆**：当前仓库是 `--depth=1` 浅克隆。跟进上游更新做 rebase 够用；如需提 PR 或查看完整历史，先 `git fetch upstream --unshallow`。
