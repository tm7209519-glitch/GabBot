> **重构后（v3，2026-12-05）：本文件「流程 = YAML + 配置」的结论已经作废。**
> 所有单元操作现在是代码：`server/physical/operations/{wechat,douyin,xiaohongshu}.ts` 里的 `defineOperation` 调用。
> 面板的「单元操作」配置卡、YAML pack、坐标录入、草稿录制都已删除；
> 助手用 `phone_flow {action:"list"}` 和 `{action:"run"}` 直接使用，遇到问题时改那个文件。
> 下面保留的是**实测数据**（每个 adb 命令的耗时、微信的界面行为），这些仍然有效；
> 凡是讲「怎么配一个流程」的段落只作历史参考。
# 真机固定流程（Phone Flows）：可扩展的单元操作平台

> 状态：**设计（v2，平台化）**。v1 只回答了「微信三个功能怎么写」；这一版回答「后面还要加几十个
> 抖音/小红书/视频号… 的单元操作时，怎么让它一直是 30 分钟一个而不是每次重写」。
>
> 关联：[`physical-phone-design.md`](physical-phone-design.md)（真机通道设计）、[`physical-phone-control.md`](physical-phone-control.md)
> （已落地的真机控制与实测结论）、`server/physical/detect/*`（已写好但**没有调用方**的视觉感知）。

---

## 0. 结论先行

1. **底层不用新写**：真机通道已有「一束手势（≤10 步、人形间隔）+ 任意 UTF-8 文本（非 ASCII 走剪贴板粘贴）+
   三个键 + 常驻 scrcpy 会话」。慢的原因只有一个：每步一次 `read_screen`（实测 **2338 ms**）+ 每步一次模型决策。
2. **流程 = 数据**（YAML）+ 一个引擎 + 一份**按机型/App 版本分桶的坐标档案**。加新操作 = 加一个 YAML +
   录一遍档案，不改代码、不改面板、不改 skill。
3. **锚点必须走项目自己已经定好的感知阶梯**（`server/physical/detect/ladder.ts`）：L0 坐标档案（命中率 ≥0.95 时免费）
   → L1 模板匹配（一次截图）→ L4 模型。**运行期不用 a11y dump**（参考设计 §0.3 D2 的立场，且它是实测最贵的一环）。
4. **抖音/小红书这类自绘（Flutter/RN）界面拿不到 a11y 节点**，所以「模板图 + 坐标档案」不是优化项，是**唯一可行**的
   主感知。这决定了平台必须以「档案 + 模板资产」为中心，而不是以「找文本」为中心。
5. 三个流程的预算：发微信消息 **3.4–4.6 s**、读未读 **0.6 s（通知）/ 11–13 s（界面）**、发朋友圈 **7–9 s**。
   新 App 的发布类流程优先走 **`ACTION_SEND` / deep link 直达**，可以省掉 4–8 步导航。

---

## 1. 实测基线（本机真机，2026-12-02）

设备：`MZR8QOEYWWGE9TNJ` / Redmi K60E（`22122RK93C`）/ Android 14 / 1080×2400 @420dpi / 微信 8.0.80 / adb over USB。

| 一次 adb 往返 | 实测 | 用途 |
|---|---|---|
| `adb shell true` | 53–63 ms | 每条命令的进程开销 |
| `input keyevent` | 115 ms | back/home/recent |
| `dumpsys window` → `mCurrentFocus` | **189 ms** | 「现在是哪个界面」——最划算的锚点 |
| `dumpsys activity top` | 172 ms | 当前 activity + pid |
| `screencap -p`（exec-out） | **432 ms**（暗屏）/ 600–900 ms（亮屏） | L1 模板锚点 |
| `uiautomator dump` | **2338 ms** | **慢的根源**，运行期禁用 |
| `dumpsys notification --noredact` | **283 ms**（1.8 MB） | 未读消息快路径 |
| `am start -W`（App 已在后台） | 122 ms | 冷启动 1–1.5 s |

一次 tap 本身只有几十毫秒（一个 scrcpy 控制消息）；步与步之间是人形间隔（`humanGap()` 中位数 380 ms）。
所以「慢」= 2.3 s/步的 dump × 步数 + 模型往返 × 步数，不是手势本身。

---

## 2. 已有能力（不要重写）

| 能力 | 位置 | 状态 |
|---|---|---|
| 手势批处理 ≤10 步 + 人形间隔 + 编舞器 + 压力包络 | `server/routes/physical-screen.ts:40-96`、`humanGap()`、`physical/inject/*` | 已有 |
| **任意 UTF-8 文本**（非 ASCII 自动剪贴板粘贴） | `server/phone-screen/scrcpy-wire.ts:104-117` `textMessage()` | **已有，中文可用** |
| 三个键 | `POST /api/physical-phones/:serial/key` | 已有 |
| 常驻会话（3 分钟空闲复用，不重复 push/forward/start） | `physical-screen.ts:221-237` `ensureHeadless()` | 已有 |
| 控件档案（分辨率/dpi/触摸节点/节律拟合） | `physical-phones.profile()`、`physical/kinematics.ts` | 已有 |
| **感知阶梯**（L0 命中率 → L1 模板 → L4 模型） | `physical/detect/ladder.ts` `chooseLevel()` | **已写好，无调用方** |
| PNG 解码 + NCC 模板匹配（无第三方依赖） | `physical/detect/png.ts`、`detect/template.ts` | **已写好，无调用方** |
| 拟人化浏览会话（随机/回滚/错点，分层限额） | `physical/scenario.ts` + `scenarios/*.yaml` | 已有，**与 flow 是两件事** |

> **中文输入**：本机没装 ADBKeyBoard（`pm list packages` 无 `com.android.adbkeyboard`），也不需要 ——
> `textMessage()` 对中文走 `SET_CLIPBOARD(9) + PASTE(1)`，一次控制消息把整段文字粘进去。所有 flow 都走这条路。

> **本设计正好补上那个空**：`physical-phone-control.md:375` 记着「视觉感知 L1–L4 ⏸ 未接，`physical/detect/*`
> 已写好，缺调用方」。flow 引擎就是那个调用方。

---

## 3. 平台分层（加 App 只加目录，不加代码）

```
server/physical/flows/
├── engine.ts            步骤执行 / 选层 / guard / 批处理 / 取证 / 命中率回写
├── schema.ts            Flow、Pack、Macro、Args 的 zod 定义
├── catalog.ts           读 packs，导出 id/app/tier/argsSchema（面板与 skill 都从这里生成）
├── anchor.ts            焦点 / 模板 / (过渡期)dump / 通知 —— 每个都走 ladder 选层
├── sheets.ts            档案分桶读写 + 学习 + 自愈
├── policy.ts            tier / 频率 / confirm / 审计
├── macros/              跨 App 共享原语（见 §3.2）
└── packs/
    ├── wechat/          pack.yaml + flows/*.yaml + macros.yaml
    ├── douyin/
    ├── xiaohongshu/
    └── …

data/physical/flows/            ← 运行时资产，不进仓库
├── sheets/<app>/<model>-<appVersion>-<wxh>-<dpi>.json    坐标 + 命中率 + 模板指纹
├── templates/<app>/<model>/<control>.png                  L1 模板（按 dpi 归一）
├── fixtures/<flow>/<step>.json                            回放带（CI 用）
└── runs/<YYYYMMDD>/<flow>-<rand>/                         失败取证
```

### 3.1 Pack（一个 App 一个包）

```yaml
# packs/douyin/pack.yaml
id: douyin
name: 抖音
package: com.ss.android.ugc.aweme
aliases: [抖音, douyin, aweme]
versionSeen: "41.4.0"
# 登录判据：焦点里看到这个 activity 才算已登录；否则 login-required，停
loginAnchor: { focus: MainActivity, and: { template: douyin/profile-tab.png } }
# 该 App 常出现的系统/自身弹窗，进入任何 flow 前都先扫一遍
guards:
  - { id: system-permission, template: system/allow-button.png, tap: true }
  - { id: app-update, template: douyin/update-later.png, tap: true }
  - { id: feed-ad, template: douyin/ad-close.png, tap: true, onlyOn: [MainActivity] }
# 该 App 的直达入口，能一步到位就不要走 UI（§5.3）
entries:
  publish: { intent: { action: android.intent.action.SEND, type: "image/*" } }
  deepLinks:
    publish: "snssdk1128://openRecord?..."      # 学习模式验证后可填
```

### 3.2 Macros（跨 App 共享原语，写一次全平台复用）

| macro | 干什么 | 为什么必须共享 |
|---|---|---|
| `open-app` | `am start -W -n pkg/entry` + 等焦点 | 每个 flow 第一步都一样 |
| `dismiss-system-dialog` | 扫权限/更新/评分/青少年弹窗并关掉 | 不共享就要在每个 flow 里重复 5 次，且新弹窗出现时 100 个 flow 一起挂 |
| `pick-media` | 相册/Photo Picker 选第 N 张（含 push + MediaStore 刷新） | 发布类通用 |
| `share-via-intent` | 用 `ACTION_SEND` + `content://media/...` 把图和文案交给目标 App | 省 4–8 步，官方入口更稳（§5.3） |
| `type-text` | 焦点检查 + 剪贴板粘贴 + 长度校验 | 中文输入唯一路径 |
| `wait-idle` | 焦点稳定 N 次 + 无弹窗 | 取代「等 3 秒」 |
| `back-to-root` | 连按 back 直到焦点回到 root | 失败恢复 |
| `login-guard` | 登录/验证码/风控页检测 | 检测到就停，不硬闯 |

Macro = 带参数的子流程（`use: pick-media {index: 1}`），作用域变量不外泄；引擎递归展开，深度上限 3。

---

## 4. Flow DSL

### 4.1 一个 flow 的完整形状

```yaml
# packs/douyin/flows/publish-image.yaml
id: douyin.publish_image
title: 抖音发图文
tier: content                     # content | social | tx（tx 一律不实现）
args:
  image:   { type: file,  required: true,  accept: [jpg, png] }
  caption: { type: string, required: true, maxLength: 2000, label: 文案 }
  at:      { type: time,  required: false, label: 定时发布 }
  visibility: { type: enum, values: [公开, 好友可见, 仅自己], default: 公开 }
result: { postId: string?, url: string?, evidence: file }
limits: { perHour: 3, perDay: 10, confirm: false }
steps:
  - { do: use, macro: open-app, args: { entry: publish } }        # 走 ACTION_SEND 直达
  - { do: expect, anchor: { focus: PublishActivity } }
  - { do: use, macro: pick-media, args: { index: 1 } }
  - { do: tap, at: publish.next }
  - { do: tap, at: publish.caption }
  - { do: text, value: "{{caption}}" }
  - { do: when, args: { visibility: 仅自己 }, then: [
      { do: tap, at: publish.visibility },
      { do: tap, at: publish.visibility.self }
    ] }
  - { do: tap, at: publish.submit }
  - { do: waitFor, anchor: { focusChanged: true }, timeoutMs: 8000 }
  - { do: screenshot, save: evidence }
```

### 4.2 步骤原语（P0 全量）

| `do` | 参数 | 成本 | 备注 |
|---|---|---|---|
| `launch` | `entry` 或 `activity`, `intent?` | 0.12–1.5 s | 支持 `ACTION_SEND`/deep link |
| `tap` | `at: <sheet 键>` / `x,y`、`holdMs?`、`until?` | ~0.4 s | `at` 走 ladder：L0 坐标 → L1 模板 → 失败即停 |
| `swipe` | `from,to,durationMs` | ~0.5 s | 走编舞器 |
| `text` | `value`、`clear?` | ~0.05 s | 剪贴板粘贴 |
| `key` | `back/home/recent` | 0.12 s | |
| `waitFor` | `anchor`,`timeoutMs`,`intervalMs?` | 锚点成本 | 轮询直到成立 |
| `expect` | `anchor` | 锚点成本 | 必须成立，否则失败 |
| `use` | `macro`, `args` | 展开 | 子流程 |
| `when` | `args/predicate`, `then/else` | — | 只允许一层（不做通用编程语言） |
| `forEach` | `over: <sheet|dump 字段>`, `max`, `do[]` | — | 读未读用 |
| `screenshot`/`dump` | `save?` | 0.43 s / 2.3 s | 取证；`dump` 运行期只允许显式写 |
| `push`/`rescan` | `file`,`to` | 0.2–1 s | 图片进相册 |

### 4.3 为什么不做成通用脚本语言

`when`/`forEach` 之外不再加循环、变量运算、函数定义。理由：flow 的失败必须**可归因**（哪个锚点、哪一步），
一旦允许任意代码，运维就退化成读别人的脚本。分支只允许「参数驱动的分支」和「未读列表这种枚举」。

---

## 5. 锚点：用项目自己的感知阶梯，别另造一套

### 5.1 三层（复用 `ladder.ts`）

```
L0 坐标档案   命中率 ≥ 0.95 → 直接用，0 adb 调用（除了手势本身）
L1 模板匹配   screencap 432–900 ms + findTemplate(region 限定) ≈ 0.6–1.2 s
L4 模型/OCR   最后手段；只在 L1 连续 2 次失配后
辅助：焦点     dumpsys window → mCurrentFocus，189 ms，回答「页面变了没」
辅助：通知     dumpsys notification，283 ms，读未读的快路径
禁止：a11y dump 运行期 —— 2338 ms 且在设备侧留 app_process
```

**命中率回写**：每次 L0 命中/失配都写回档案（`hits/misses`），`chooseLevel()` 自动把不靠谱的控件从 L0 降到 L1。
这就是「加很多 App 之后仍然可维护」的关键：**坏掉的控件自己会降级并出现在健康报告里**，不用人肉巡检 100 个 flow。

### 5.2 自绘界面（抖音/小红书）的现实

抖音的发布页、小红书的发布页大量是 Flutter/RN 自绘 —— **`uiautomator dump` 拿不到节点，L2 文本锚点不存在**。
所以对这类 App：

- 主感知 = L0 坐标 + L1 模板，模板图是**一等资产**（`templates/<app>/<model>/<control>.png`）；
- 每个控件模板限定 `region`（省 3–5× 时间），并按 dpi 归一（1080 与 1440 共享一套，scale 后匹配）；
- 学习模式一次性把模板从截图里裁出来，人只需确认「这个框对不对」；
- 校验用「模板命中 + 焦点串」组合，不指望文本。

### 5.3 先试直达，再写 UI 流程（省一半步骤）

- **`ACTION_SEND`**：`am start -a android.intent.action.SEND -t image/* --eu android.intent.extra.STREAM content://media/external/images/media/<id> --es android.intent.extra.TEXT "文案" -p <包名>`。
  抖音（41.4.0）/ 快手（14.10.40）实测都注册了该入口（见 §10.0），直接把图 + 文案送进发布页，省掉 4–8 步导航。
  `content://` 的 `<id>` 从 MediaStore 查（**实测通过**，见 §10.0）：
  `content query --uri content://media/external/images/media --projection _id:_display_name`，按名字挑行。
- **Deep link**：`snssdk1128://`、`xhsdiscover://` 等能直达「发布/搜索/会话」，用学习模式验证一次，能用就写进 `pack.yaml.entries`。
- 直达失败（App 没注册 / 版本变化）自动回落到 UI 流程（同一 flow 的 `else` 分支，宏 `open-app` 负责）。
- ⚠️ **实现注意**：`content query --where "_display_name='x.jpg'"` 这种带引号的参数经过 `powershell → adb → 设备 sh` 三层会被吃引号
  （实测报 `no closing quote` / `Invalid token`）。引擎里一律**以 argv 数组调 adb**，不拼字符串；查询也优先
  「全量取回 + 本地过滤」，别在设备侧写 `--where`。

---

## 6. 档案（sheets）：分桶、学习、自愈

### 6.1 分桶键

`sheetKey = <app>@<appVersion>|<model>|<wxh>|<dpi>|<locale>`

理由：微信 8.0.80 vs 8.0.50、1080p vs 1440p、中文 vs 英文，坐标都可能不同。分桶让灰度/改版只影响一桶，
其余桶继续跑；桶内没有档案时自动进入学习模式（对该桶）。

```jsonc
{
  "key": "com.tencent.mm@8.0.80|22122RK93C|1080x2400|420|zh-CN",
  "learnedAt": "2026-12-02T12:31:00Z",
  "at": {
    "home.search":       { "point": [928, 132], "template": "wechat/home-search.png", "hits": 42, "misses": 1 },
    "chat.send":         { "point": [1010, 2244], "template": "wechat/chat-send.png", "hits": 17, "misses": 0 }
  },
  "flows": { "wechat.send_message": { "runs": 12, "ok": 11, "lastMs": 3820 } }
}
```

### 6.2 学习模式（新增一个 flow 的核心成本）

`POST /api/physical-flows/:id/learn {serial}`，面板上人看着它走一遍：

1. 逐步执行，每步前后取 `focus`；
2. 每步取一张截图，按 `at` 的声明裁出控件矩形（或让人在面板上框一下）；
3. 写入该桶档案 + 模板图 + 一条回放带（`fixtures/<flow>/<step>.json`）；
4. 记录 `appVersion`、`model`、`dpi`，供后续分桶命中。

首次约 2–3× 时间；之后 L0 直跑。**新增一个 flow 的目标成本：录制 5 分钟 + 改 YAML 10 分钟 + 验收 15 分钟 = ≤30 分钟。**

### 6.3 自愈

某个锚点在 L0 失配 → 引擎自动 L1（模板，region 限定）；L1 连续 2 次失配 → 报 `ui-changed`，
并在后台对该步做一次「重新裁模板」的尝试（人确认后写回）。绝不「猜一个坐标继续点」。

---

## 7. 失败分类学（运维规模化的关键）

每个失败都带一个**可执行**的分类，面板/邮件/Skill 都按它给下一步动作：

| reason | 触发 | 引擎动作 | 人做什么 |
|---|---|---|---|
| `arg-invalid` | 参数不符合 schema | 立即失败 | 修参数 |
| `not-installed` | `pm list packages` 无该包 | 立即失败 | 装 App |
| `login-required` | `loginAnchor` 不成立 | 停 | 登录（永不代填密码） |
| `captcha` | 匹配到验证码模板 | 停 + 留证 | 手动过 |
| `system-dialog` | guard 匹配到未知弹窗 | 尝试关闭一次，失败即停 | 补一条 guard |
| `ui-changed` | L0 失配且 L1 连续 2 次失配 | 停 + 留证 + 标该步 | 重录该 flow |
| `target-missing` | 搜索无结果 / 列表空 | 停 | 检查名字 |
| `rate-limited` | 触发 `policy.ts` 的配额 | 排队到窗口外 | 调配额 |
| `network` | 焦点停在「无网络」页 | 退避 60 s 重试一次 | — |
| `aborted-by-person` | 人接管了手机（`phoneHold`） | 停，不回滚 | — |
| `tx-blocked` | flow 声明了 tx 或触发了支付页模板 | 立即停 | 人工操作 |

---

## 8. 交付面：加 flow 不改前端、不改 skill

### 8.1 面板：从 `args` schema 自动生成表单

`catalog.ts` 把每个 flow 的 `args` 导出成 JSON Schema 子集（`string|number|bool|enum|file|time`），
面板一个通用组件 `FlowRunnerCard` 渲染表单 + 「运行」+ 进度（step/总步数）+ 上次耗时 + 失败证据。
**100 个 flow 也只有这一个组件**，新 flow 零前端改动。

### 8.2 MCP 工具：一个就够

```jsonc
{ "name": "phone_flow",
  "description": "Run a fixed phone operation in one call. list → run. Douyin/Xiaohongshu/WeChat publishing, messaging and reading are all here; do NOT tap through them step by step. Only when a flow reports a failed anchor should you fall back to tap_text + screenshot.",
  "inputSchema": { "anyOf": [
    { "action": "list", "app?": "douyin" },
    { "action": "run", "id": "douyin.publish_image", "args": {...}, "confirm"?: true }
  ] } }
```

`list` 的输出就是「这个 App 能做什么」的机器可读清单 —— bot 不需要背 100 个工具名。

### 8.3 Skill：自动生成摘要，人只写 App 级约定

`skills/phone-flows/SKILL.md` 由 catalog 生成「能力清单 + 参数」，人只维护三件 App 级的事：
① 这个 App 能做什么、② 发布类要不要确认、③ 该 App 的禁区（抖音直播间、小红书私信风控页…）。
每加一个 App，Skill 只增一段，不用重写规则。

---

## 9. 策略与治理（`policy.ts`，引擎强制）

| 维度 | 规则 | 落点 |
|---|---|---|
| tier | `content` 发布 ≤3/小时、≤10/天；`social` 私信 ≤20/小时且步间地板 8 s；`tx` **不实现** | `limits` 声明 + 引擎计数（按 App+账号） |
| confirm | 发布/私信首次运行需人确认；朋友圈「发表」必确认 | 面板 + `phone_flow.confirm` |
| 人优先 | 流程运行期持 `phoneHold`，人一接管即 `AbortSignal` 停止 | 复用 `index.ts:2086` 的闸门 |
| 并发 | 一台真机同时只跑一个 flow（serial 级队列），多机并行 | `flows/engine.ts` |
| 审计 | 每次 run 记 `{flow, argsHash, argsLength, ms, ok, reason, sheetKey}`；**正文不落盘** | `runs/` 索引 |
| 禁配 | 不代填密码、不读通知里的验证码、不碰支付 | `guards` + `tx-blocked` |
| 拟人 | 步间仍走 `humanGap()`（中位 380 ms）；不给「零间隔」开关 | 复用编舞器 |

---

## 10. 首批实例

### 10.0 真机实测：直达入口清单（2026-12-02，Redmi K60E / Android 14）

`cmd package query-activities` 的实测结果决定了「能直达就别走 UI」这条原则对哪些 App 成立：

| App | 本机版本 | `ACTION_SEND image/*` | `ACTION_SEND video/*` | `text/plain` | Deep link |
|---|---|---|---|---|---|
| 抖音 `com.ss.android.ugc.aweme` | 41.4.0 | ✅ `.share.OpenPlatformShareRealActivity`、`.share.ui.SystemShareNewActivity` | ✅ 同上 | ❌ 未注册 | ✅ `snssdk1128://` → `.app.DeepLinkHandlerActivity` |
| 快手 `com.smile.gifmaker` | 14.10.40 | ✅ `.UriRouterActivity.alias`、`.ThirdPartyShareFriendsActivity` | ✅ | ❌ | 未测 |
| 快手极速版 `com.kuaishou.nebula` | 已装 | ✅ | ✅ | ❌ | 未测 |
| 小红书 `com.xingin.xhs` | **未安装** | 未验证 | 未验证 | 未验证 | 未验证 |
| 微信 `com.tencent.mm` | 8.0.80 | ✅ `.ui.tools.ShareImgUI`、`ShareToTimeLineUI`、`ShareToStatusUI` 等 | ✅ `ShareImgUI`、`ShareToStatusUI` | ✅ `ShareImgUI`、`AddFavoriteUI` | 未测（未见 `wechat://` 接收方） |

> **更正**：早先这张表把微信写成「无公开入口」，是因为第一次查询只在结果里筛了抖音/快手，没有筛 `com.tencent.mm`。
> 2026-12-02 用 `scripts/flows-probe.ts --app wechat` 复查，微信其实注册了 `ACTION_SEND`：`text/plain` 落在
> `.ui.tools.ShareImgUI`（分享给联系人），`.ui.tools.ShareToTimeLineUI` 就是朋友圈发表页。所以
> `wechat.post_moment` 现在用 `launch.intent` 一步进发表页，省掉「发现 → 朋友圈 → 相机」三步。

MediaStore 路径**实测通过**：`adb push` 一张图到 `/sdcard/DCIM/Camera/` →
`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///…` → 查询得到 `_id=1000013053` →
`content://media/external/images/media/1000013053` 可作为 `EXTRA_STREAM` 交给 `ACTION_SEND`（测试文件已清理）。

结论：**抖音/快手的发布类 flow 第一版就必须先写 `ACTION_SEND` 直达**；`text/plain` 未注册意味着
**抖音私信无法直达，只能 UI flow**（搜索 → 会话 → 输入 → 发送）。小红书入口等装上 App 后再实测补表。

### 10.1 微信（P0 先做，三流程）

| flow | 步骤 | 预算 |
|---|---|---|
| `wechat.send_message` | launch→搜索→选人→输入→发送→back×2 | **3.4–4.6 s** |
| `wechat.read_unread` | 通知模式 283 ms；界面模式每会话 1 次 dump | **0.6 s / 11–13 s(3 个)** |
| `wechat.post_moments` | 发现→朋友圈→相机→选图→文案→发表 | **7–9 s** |

细节（坐标档案键、`ChattingUI` 不可 resolve 所以用「焦点离开搜索页」判据、结果列表必须出现完整名字才点）见 附录 A，
保持 v1 的实测结论不变。

### 10.2 抖音（P1，41.4.0 已实测入口）

- `douyin.publish_image`：`ACTION_SEND image/*` 直达（`.share.OpenPlatformShareRealActivity`）→ 选图宏 →
  文案 → 可见性 → 发表（~6–8 s）。直达省掉「+ → 相册 → 选图 → 下一步」4 步。
- `douyin.publish_video`：`ACTION_SEND video/*` → 封面/文案 → 发表。视频转码在 App 内，必须
  `waitFor` 模板「发布成功」而不是固定超时（转码 5–30 s 不等）。
- `douyin.dm`（私信）：**没有 `text/plain` 入口，只能 UI flow** —— 首页搜索 → 用户 → 进会话 → 输入 → 发送；
  `tier: social`，8 s 地板、20/小时上限。
- 抖音自绘页多：全靠 L0 模板档案，控件模板必须成资产（§5.2）。
- `snssdk1128://` 已确认由 `.app.DeepLinkHandlerActivity` 接收：发布/搜索/会话的直达参数等学习模式验证后写进 pack。

### 10.3 小红书（P1，本机未安装 → 入口待实测）

- 本机 `com.xingin.xhs` 不存在，`xhsdiscover://` 也查不到接收方，所以这一节的入口结论**一律标记未验证**，
  装上 App 后照 §10.0 的表补测三行（image/*、video/*、deep link）再定流程首步。
- `xiaohongshu.publish_note`：直达（或回落 UI）→ 选图（最多 9 张，`forEach`）→ 标题 + 正文 + 话题
  → 发表。注意标题/正文是两个输入框，且话题必须选中联想项（`tap publish.topic.firstResult`），否则话题不生效。
- `xiaohongshu.comment`：`social` 档。

### 10.4 后续 App 的成本模型

| 动作 | 目标成本 |
|---|---|
| 新增一个 App（pack + 2 个 flow + 档案） | **≤ 2 小时** |
| 新增一个 flow（录制 + YAML + 验收） | **≤ 30 分钟** |
| App 改版修复（重录受影响的 1–2 个 flow） | **≤ 10 分钟** |
| 新增一个面板/工具入口 | **0 分钟**（自动生成） |

---

## 11. 测试：回放带 + 注入，CI 不接真机

- **单元**：`fakeAdb`（`server/physical-phones.test.ts` 的套路）+ 假 `play`，断言步骤序列、选层、guard、失败分类。
- **回放**：学习/真实运行把每个 anchor 的原始响应存进 `fixtures/`（focus 字符串 / dump XML / 缩略 PNG），
  CI 里 `runFlow` 吃回放带，断言「同样的输入 → 同样的步骤与分支」。App 改版时先跑回放看哪一步变了。
- **夜间自检**（P2）：每天挑每个 App 的 1 条 flow 在真机上跑一次「只读版」（`dryRun: true`：只做锚点校验，
  不做写入动作），失败就推到面板/邮件。这样 100 个 flow 不会悄悄烂掉。
- **真机手工验收**（发布类必须人看）：发到「文件传输助手」/ 抖音私密账号 / 小红书仅自己可见，跑 10 次统计成功率与耗时。

---

## 12. 速度预算（汇总）

| 场景 | 现在 | 流程化 | 关键节省 |
|---|---|---|---|
| 微信发一条文字 | 40–60 s | 3.4–4.6 s | dump 8 次 → 1 次；模型往返 8 次 → 1 次 |
| 微信读 3 个未读 | 60–120 s | 0.6 s / 11–13 s | 通知快路径 / 每会话 1 次 dump |
| 微信发图文朋友圈 | 90–150 s | 7–9 s | 同 |
| 抖音发图文 | ~120 s | 6–8 s | `ACTION_SEND` 直达省 4–8 步 |
| 小红书发笔记 | ~150 s | 8–12 s | 同上 + `forEach` 选图 |

---

## 13. 分阶段与人天

| 阶段 | 内容 | 人天 | 验收 |
|---|---|---|---|
| **P0** | `schema/catalog/anchor/sheets/engine/policy` + `macros` 骨架 + 微信 `send_message`/`read_unread` + 路由 + `FlowRunnerCard` 自动表单 + `phone_flow` 工具 | 3 | 连发 10 条 ≥9/10、单条 ≤6 s；读 3 会话 ≤20 s；失败必留证 |
| **P1** | 学习模式 + guard 流水 + `ACTION_SEND`/deep link + 模板资产生成 + 抖音 2 条 + 小红书 1 条 + 失败分类面板 | 3–4 | 新增 App ≤2 小时，新增 flow ≤30 分钟（用秒表验） |
| **P2** | 回放带 CI + 夜间只读自检 + 命中率健康看板 + 模板自动重裁 | 2 | 100 个 flow 的「健康」一屏可见；改版平均修复 ≤10 分钟 |
| 之后 | 每 App 2 小时、每 flow 30 分钟 | — | — |

---

## 14. 风险与未决

| 风险 | 影响 | 处理 |
|---|---|---|
| 自绘界面 + 灰度 UI（抖音/小红书） | 坐标/模板失效 | 模板资产 + `ui-changed` 分类 + 夜间自检 + 30 分钟重录 |
| `FLAG_SECURE` 页面 | `screencap` 全黑，L1 不可用 | 该 flow 只用焦点锚点；或退到「点击后靠下一屏焦点判断」 |
| `ACTION_SEND` 被 App 收紧（只认自家 FileProvider） | 直达失败 | 自动回落 UI flow；`content://media` id 是官方可行路径 |
| 多账号同机 | 档案串味 | 一台真机绑一个 bot 一个账号（已有 `bind`），sheet 键再加 `accountHint` |
| 平台审核/风控 | 账号被限 | quota + 8 s 地板 + 不做「批量群发」flow；tx 不实现 |
| 100 个 flow 的维护成本 | 隐性腐化 | 命中率看板 + 夜间只读自检 + 回放带 |
| 模板图体积 | 仓库/磁盘膨胀 | 模板只存控件矩形、灰度、按 dpi 归一；单 App < 200 KB |
| 设备侧 shell 的引号地狱 | 参数被多吃一层，`--where` 类查询直接报错 | 引擎一律 argv 数组调 adb；查询在宿主侧过滤（§5.3 的实测坑） |
| Android 14 起 `MEDIA_SCANNER_SCAN_FILE` 被标记弃用 | 个别 ROM 上相册不刷新，`EXTRA_STREAM` 指向空的 id | 实测本机有效；保留「相册第一格」回退，并在报告里区分 `rescan-failed` |
| 未验证的 App 入口（小红书等） | 首步直达失败率高 | pack 里 `entries` 允许为空 → 首次运行强制走 UI 并标 `unverified`，装好 App 后跑 §10.0 的表补测 |

---

## 15. 与既有设计的关系

- 不改 `physical-screen.ts` 的 `Gesture` 协议，只多暴露一个 `play(serial, steps)`；
- 不改 `scenario.ts`：`flow`（确定性、可回归）与 `scenario`（拟人化浏览）并存；
- 不改 `phone-proxy.ts` 已有工具语义，只加一个 `phone_flow`；
- 不新增全局设置（守 `DESIGN.md` §2）：有哪个 App 的 flow，由 `GET /api/physical-flows` 说话；
- 正好给 `physical/detect/ladder.ts`、`png.ts`、`template.ts` 补上调用方。

---

## 16. 交付物归属：哪部分是内置能力、哪部分是数据、哪部分是 skill、哪部分是面板工具

一句话：**引擎是内置能力，单元操作是数据包，Skill 只是用法契约，面板工具只用于「运营台」那种独立外壳。**
四者的边界由「谁需要 adb / hub / 闸门 / 进程内状态」决定，不是由喜好决定。

| 层 | 交付形态 | 位置 | 谁能改 | 怎么生效 | 坏了影响谁 |
|---|---|---|---|---|---|
| 引擎（执行、选层、guard、取证、policy、HTTP API、`phone_flow` 工具） | **内置能力**（随软件发版） | `server/physical/flows/*`、`server/routes/physical-flows.ts`、`server/drivers/phone-proxy.ts` | 我们（发版） | 重启服务/升级 App | 全部 flow；需 CI + 回放带兜底 |
| 单元操作定义（一个操作 = 一个 YAML） | **数据包**（可热加，无需发版） | 内置 `flows/packs/builtin/`，用户覆盖 `data/physical/flows/packs/` | 你/运营（改 YAML） | 下一次 `GET /api/physical-flows` | 只有那一条 flow |
| 设备档案与模板（坐标、模板图、命中率、回放带） | **运行时数据**（学习生成） | `data/physical/flows/{sheets,templates,fixtures,runs}/` | 学习模式自动写 | 立即 | 只有那一桶（机型/版本） |
| 用法契约（先 flow 后手动、失败怎么回落、哪个 App 要确认） | **Skill**（纯文本，无运行时） | `skills/phone-flows/SKILL.md` + `manifest.json` | 你/团队 | 下一次会话加载 | bot 的行为；不影响手机侧 |
| 运营台（批量排队、多账号排期、结果看板） | **面板工具**（可选外壳） | `src/panel-tools/<id>/` 或独立包 | 独立开发 | 导入 + 按 bot 开启 | 只有这个 tab；调 API，不碰手机 |

为什么这样切：

1. **Panel Tool 拿不到特权**：它是独立 bundle 的组件，通过 `api` 客户端调 `/api/...`。它既不能 spawn adb，
   也拿不到常驻 scrcpy `hub`、`phoneHold`/`phoneGate` 闸门和 `DATA_DIR`。而这四样正是 flow 引擎的命门。
   所以「执行」必须在主应用内 —— 这也符合你们 `docs/plans/media-ai-team-02-panel-tools.md` 的原文立场：
   主应用只提供「注册 + 渲染 + 按 bot 开启」的框架，业务逻辑不进核心；需要特权的部分以 MCP 形式暴露，
   Panel Tool 只声明依赖（`manifest.mcpServers` / `capabilities`）。
2. **Skill 不承载能力**：Skill 是文本，什么也执行不了。没有内置的 `phone_flow`，Skill 只能教模型逐步点
   —— 正是这次要去掉的东西。Skill 的价值在「契约与优先级」：先用 flow、只在锚点失败时回落、发布要确认、
   各 App 禁区。它还能被人随手改而不发版。
3. **单元操作必须离开代码**：你后面要加几十个，进代码就得跟着发版；进 YAML 就是热加。
   文档里已经把成本写成硬指标：新增 flow ≤ 30 分钟、新增 App ≤ 2 小时。
4. **面板按钮也不新建前端**：`FlowRunnerCard` 从 `args` schema 自动生成表单，100 个 flow 共用这一个组件，
   所以「加一个操作」不产生前端工作量 —— 这也是为什么不需要为每个操作做一个 Panel Tool。

因此「最终交付」是四件东西同时存在，缺一不可：

- 内置能力（引擎 + API + `phone_flow`）：**能力本体**
- 流程数据包（YAML，含你后面要加的抖音/小红书操作）：**扩展点**
- 学习产物（档案/模板/回放带）：**稳定性的来源**
- 薄 Skill：**bot 的用法契约**
- 面板工具：**可选**，只在要做独立「运营台」时出现（它调内置 API，不碰手机）

---

## 17. 新增能力怎么加：四条路径（导入 / 学习 / 发版 / 外壳）

「新增能力」在这个设计里不是一个动作，而是四条，按「有没有新的执行语义」来分：

| # | 你要加的东西 | 路径 | 发版？ | 谁做 | 生效时间 | 成本 |
|---|---|---|---|---|---|---|
| 1 | 参数（收件人、文案、图片、可见性） | 运行参数 | 否 | 用的人 | 立即 | 0 |
| 2 | **同一 App 的新操作**（抖音评论、微信加好友、小红书点赞） | **新增 YAML flow** | **否** | 你/运营 | 下一次 catalog 刷新（≤5 s） | 30 分钟 |
| 3 | **新 App**（视频号、B 站、闲鱼…） | **导入一个 pack 目录/zip** | **否** | 你/运营 | 同上 | 2 小时（含学习） |
| 4 | 坐标/模板/回放带 | **学习模式**（面板点一下） | **否** | 引擎自动 + 你确认 | 立即 | 5–15 分钟 |
| 5 | **新的执行语义**：新步骤原语、新锚点种类（OCR/端侧模型）、新注入后端（UHID）、新调度策略 | **改本软件 + 发版** | **是** | 我们（PR） | 重启/升级 | 半天起 |
| 6 | 面向人的台面（批量排期、多账号看板、审核流） | Panel Tool 导入，或内置组件 | 外壳不用 / 内置要 | 你或我们 | 导入即生效 | 按需求 |

判据只有一句：**手机侧要做的事，是否已经能用现有原语（tap/swipe/text/key/waitFor/expect/use/when/forEach/screenshot/push）和现有锚点（L0/L1/焦点/通知/dump）表达出来？**
能 → 路径 2/3/4，纯数据；不能 → 路径 5，进代码。

### 17.1 Pack 就是一个可导入单元

```
<app>-<version>.zip                 ← 导入单元，纯数据，不含任何可执行代码
├── pack.yaml                       # id/package/version/requires.engine/loginAnchor/guards/entries
├── flows/*.yaml                    # 这个 App 的每个单元操作
├── macros.yaml                     # App 内子流程（可选）
├── fixtures/*.json                 # 回放带（可选，脱敏后才导出，见 §17.4）
└── CHANGELOG.md
```

`schemaVersion` 与 `requires.engine` 让「旧引擎 + 新包」被明确拒绝，而不是半跑：

```yaml
id: douyin
version: 1.2.0
schemaVersion: 1
requires: { engine: ">=0.4.0" }     # 低于此版本拒装，并提示需要升级软件
```

导入的三条入口（同一套校验）：

```bash
# 1) 面板：真机卡片 →「流程包」→ 导入 zip（给运营用）
# 2) 命令行（CI / 批量装机）
pnpm omb flows validate ./douyin-1.2.0.zip     # 只校验：schema、宏引用、tier、requires
pnpm omb flows import   ./douyin-1.2.0.zip     # 校验通过才落地，旧版本留到 .previous/
pnpm omb flows export   douyin > douyin.zip    # 导出当前生效版本（含本地覆盖）
pnpm omb flows list                            # builtin / local / 覆盖关系
# 3) 开发机：直接把目录拷进 data/physical/flows/packs/<app>/（改完即热加载）
```

导入校验（全部通过才落地）：`schemaVersion ≤ 引擎支持的`、`requires.engine` 满足、`flows[].id` 以 `<app>.` 前缀、
引用的 macro 存在、`tier ∈ {content,social,tx}` 且 `tx` 的 flow 一律拒绝、`args` 是合法 schema 子集、
`at:` 引用的 sheet 键**允许缺失**（缺了就走学习模式）。失败就整包拒绝，不留半套。

### 17.2 覆盖顺序与回滚

```
data/physical/flows/packs/<app>/<id>.overrides   （最高，单个 flow 的微调）
data/physical/flows/packs/<app>/                 （你导入的包）
server/physical/flows/packs/<app>/               （内置，随软件升级）
```

- 同名 flow：**用户包覆盖内置**，面板标「本地覆盖」并提供「对比 / 回退到内置」；
- 导入时旧目录整体移到 `packs/.previous/<app>-<version>/`，`pnpm omb flows rollback <app>` 一条命令回退；
- 软件升级只动 `server/.../packs/`，**永不碰 `data/`**；内置包若改了同名 flow，面板提示「内置已更新，本地仍在覆盖」。

### 17.3 学习与试跑（导入之后、上线之前）

```bash
# 1) 学习：人在面板上看着走一遍，写 sheets + templates + fixtures
curl -X POST localhost:8799/api/physical-flows/douyin.comment/learn \
     -H 'content-type: application/json' -d '{"serial":"MZR8QOEYWWGE9TNJ"}'

# 2) 干跑：只校验锚点，不写入（不发评论、不发消息）
curl -X POST localhost:8799/api/physical-flows/douyin.comment/run \
     -H 'content-type: application/json' -d '{"serial":"MZR8QOEYWWGE9TNJ","dryRun":true,"args":{...}}'

# 3) 真跑一次（私密/小号），看 FlowReport 的每步耗时与锚点结果
```

`dryRun` 是硬要求：**导入的包不给人「直接批量跑」的机会**，必须先 learn → dryRun → 一次真跑，才允许进队列。
这条把「导入别人写的包」的风险压到最低：一个写错的坐标最多浪费一次干跑，不会连发十条。

### 17.4 数据与隐私边界

- **`sheets` / `templates` 不随包走**：坐标和模板与机型、dpi、App 版本强绑定，跟着包走只会带来「在 A 手机学会的
  坐标被用到 B 手机」的静默错点。导入后在目标机上重学一遍（≤15 分钟）。
- **`fixtures` 默认不导出**：dump XML 与截图可能含聊天内容/昵称。导出必须显式 `--with-fixtures`，
  且导出前过一遍脱敏（文本替换成长度标记）。
- **`runs/`（失败取证）永不导出**，只留在本机。
- pack 里**只能是 YAML/JSON/PNG**，导入器拒收任何脚本、可执行位、软链接——这也是「导入是安全的」的前提。

### 17.5 什么时候必须改软件（路径 5）

| 需求 | 为什么数据表达不了 |
|---|---|
| 新的步骤原语（如 `long_press_drag`、`multi_finger_pinch`） | 原语 = 编舞器 + 注入格式，属执行层 |
| 新的锚点种类（OCR、端侧小模型、`dumpsys` 新字段） | 感知层，且要重算成本与选层规则 |
| 新的注入后端（UHID 真机零足迹） | `physical/inject/*` 的协议实现 |
| 调度/闸门变化（多机并行、优先级、与人抢机的策略） | 进程内状态与并发语义 |
| 新 App 需要**系统级**配合（如安装辅助 App、ADB 权限提升） | 超出「点屏幕」的范围 |

这些走 PR：本地 checkout → `pnpm dev:server` + `pnpm dev` → `pnpm vitest run server/physical` + `pnpm typecheck`
→ 发版；发版说明里写清 `requires.engine` 的抬升，让旧包被明确拒绝而不是半跑。

### 17.6 团队与仓库策略（让导入真的可运维）

- **pack 放私有仓库**，进 CI：`pnpm omb flows validate` + `vitest run`（回放带）+ 一台真机上的 `dryRun` 自检；
- PR 里必须附 `FlowReport`（耗时、每步锚点）与一段 `screencap` 证据；
- 每个 pack 一个 `OWNER`（谁负责重录）；App 发新版时 CI 自动跑该 App 的 dryRun，红了就 @OWNER；
- 内置包只放「通用且稳定」的（微信/抖音/小红书的首批），长尾操作一律走本地包，避免每次发版都拖着几十个 YAML。

---

## 18. 面板入口「单元操作」+ 一键交给助手录制（用户提的交互）

目标交互：手机页底部（「管理真机」旁边）多一个 **单元操作** 配置项 → 点开看到所有已定义的单元操作 →
点「添加」→ 自动在这个助手的对话框里选中 `phone-flow-author` 技能 → 人补一句「我要加微信加好友」→
助手上手机走一遍，把它变成一条可复用的 flow。

这套交互**不需要新机制**，全部落在已有零件上：

| 需要的东西 | 已有零件 |
|---|---|
| 把文字塞进指定 bot 的输入框 | `src/lib/drafts.ts` 的 `leadComposerDraft(draftId, text)` / `appendComposerDraft`（`draftId = bot:<botId>:<threadId>`） |
| 「选中一个 skill」 | composer 的 `/` 选择本质就是插入一个文本 token；预填 `/phone-flow-author` 等于选中它 |
| skill 只在该出现时出现 | `skills/phone-flow-author/manifest.json` 的 `triggerTerms` 含技能 id 与中文说法（`单元操作`/`新增单元操作`/`加一个操作`…） |
| 按 bot 开关技能 | `server/native-skill-choices.ts` 的 per-bot 开关（`skill-state/<botId>/native-skills.json`） |
| 列出所有单元操作 | `GET /api/physical-flows`（catalog） |

### 18.1 交互逐步

1. 面板「单元操作」列表：`id` / 名称 / App / 参数 / tier / 上次耗时 / 健康（L0 命中率）。空态一行「还没有单元操作」。
2. 点 **添加** →
   `POST /api/physical-flows/authoring/open {botId}`：
   - 给这个 bot 打开 `phone-flow-author` 的单 bot 开关（不动全局默认，所以别的 bot 看不到这条技能）；
   - 返回 `{ skillId, draftId: "bot:<botId>:<threadId>", template }`。
3. 前端 `leadComposerDraft(draftId, "/phone-flow-author \\n我想新增一个单元操作：")`，并把面板切到该 bot 的对话。
   预填是**幂等**的（`leadComposerDraft` 已经实现「只加一次，不叠加」）。
4. 人补一句描述发出去。技能被显式 `/` 选中 + 触发词命中，必定进上下文。
5. 助手按 §17.3 的 loop 干活：`phone_flow list`（有没有重复）→ `draft begin` → **在真机上一步步做一遍**
   （每一步 `tap_text` / `tap` / `text` 都经引擎，recorder 顺手记下焦点、控件矩形、模板截图）→ `draft save`。
6. 面板立刻出现这条新操作，带「草稿」徽标；人点 **试跑**（`dryRun`，只校验锚点不写入）→ 再真跑一次 →
   **启用**。启用后它才出现在按钮区与 `phone_flow list` 里。

### 18.2 为什么让助手「做一遍」而不是「写一份」

模型凭空写坐标必错；而它**真的点下去**的时候，引擎能拿到唯一正确的事实：这次点击的焦点串、控件边界、
模板像素。所以「录制」不是额外模式，而是把 §6.2 的学习模式接在助手的操作上：
助手负责「先做什么后做什么 + 文字」，引擎负责「点在哪、怎么确认」。
人只做两件机器做不了的事：**描述意图**、**在改动不可逆时点头**。

### 18.3 落地清单（P0/P1）

| 文件 | 作用 |
|---|---|
| `skills/phone-flow-author/{SKILL.md,manifest.json}` | **已建**（`defaultEnabled:false`，靠 `authoring/open` 按 bot 打开） |
| `src/components/UnitOperationsCard.tsx` | 列表 + 添加/编辑/学习/停用；挂在 `AndroidDevicePanel` 的「管理真机」旁 |
| `POST /api/physical-flows/authoring/open` | 打开单 bot 技能开关 + 返回 draftId/模板（loopback + `androidAllowed` + 审计） |
| `phone_flow {action:"draft", op:begin/step/save/discard}` | 草稿与 recorder；`save` 才落 YAML |
| 草稿生命周期 | 24 h 未 save 自动丢弃；`discard` 立即删；草稿不参与 `run` |

### 18.4 边界

- 草稿**不会**自动启用，也不会被排队调度；只有「试跑通过 + 人点启用」才生效（同 §17.3）。
- `tx` 类操作在 `draft begin` 就被拒绝（`tx-blocked`），不给「先录下来再想办法」的余地。
- 录制期间手机被占用属于正常：它走 `phoneHold`，人一接管就暂停，草稿保留。

---

## 19. P0 已落地（本次实现）与还剩什么

已进仓库并通过 `tsc -b` / `tsc -p tsconfig.server.json` / `oxlint --deny-warnings` / `vitest`（flows 21 例、路由 6 例、
技能库 14 例、真机通道 186 例、面板卡片 5 例）：

| 文件 | 内容 |
|---|---|
| `shared/phone-flows.ts` | 线协议：`FlowSummary`、`FlowRunReport`、`FlowsAnswer`、`AuthoringOpenAnswer`、11 种 `FlowReason` |
| `server/physical/flows/schema.ts` | flow / pack / macros 的 zod 契约；`flowArgs()` 供面板自动造表单；`flowPoints()` 供试跑报缺口 |
| `server/physical/flows/anchor.ts` | 焦点（190 ms）/ 文本 dump（2.3 s）/ 截图 / 模板匹配（`detect/png.ts` + NCC）/ 通知 五档锚点 |
| `server/physical/flows/sheets.ts` | 分桶档案：`<app>@<version>|<model>|<wxh>|<dpi>|<locale>`，坐标 + 命中率 + 每次运行的成败 |
| `server/physical/flows/policy.ts` | 分层配额（content 3/小时、social 20/小时…）、新通道冷却、`tx-blocked` |
| `server/physical/flows/natural.ts` | 风控层：五种时刻的人形停顿、落点抖动、运行间隔（见 §20） |
| `server/physical/flows/engine.ts` | 一次走完：手势列车（≤10 步合并）、锚点校验、`when` 一层分支、`use` 子流程、失败取证、`dryRun` |
| `server/physical/flows/catalog.ts` | builtin + `data/physical/flows/packs` 覆盖，坏文件只报不拖垮列表 |
| `server/physical/flows/port.ts` | 与真机镜像共享同一条 scrcpy 会话的播放口（`physical-screen.ts` 注册） |
| `server/physical/flows/tool.ts` | bot 侧 `phone_flow {action:list\|run}` |
| `server/routes/physical-flows.ts` | `GET /api/physical-flows`、`/:id/run`、`/:id/learn`、`/authoring/open`、`/packs/:app`（GET 导出、POST 导入） |
| `server/physical/flows/health.ts` | 健康：`summarise`（不碰手机，报每条的已知/缺失坐标与成功率）+ `checkFlows`（逐条 dryRun） |
| `server/physical/flows/png-encode.ts` | 反向写 PNG（裁剪一个控件框），让学习能留下模板 |
| `server/physical/flows/nodes.ts` | 屏幕树解析 + `tapNode`（按文字找控件、点它的中心）+ `collect`（把屏幕上的字读进结果） |
| `server/physical/flows/packs.ts` | pack 导入/导出：整包校验（一个文件错就整包不写）、旧版留 `.previous/<app>` |
| `server/physical/flows/drafts.ts` | 录制器：`begin → step → save`，把助手真机做过的动作写成 flow 文件并教会这台手机坐标 |
| `server/physical/flows/device.ts` | 一次读齐版本/机型/分辨率/dpi/语言，决定坐标桶 |
| `server/physical/flows/packs/douyin/` | `douyin.publish_image`（push+rescan 进相册再走发布）、`douyin.dm`（私信，纯 UI） |
| `server/physical/flows/nightly.ts` | 夜间自检：多台手机逐条 dryRun，结果落 `physical/flows/health/<date>.json`，有坏的就非零退出 |
| `scripts/flows.ts` | 终端入口：`list` / `import <dir> [--app]` / `export <app> <dir>`（只碰文件，不需要服务器） |
| `scripts/flows-nightly.ts` | 给 cron / 任务计划程序调的那一行：`--serial` 指定手机、`--json` 机器可读、坏了退出码 1 |
| `src/components/UnitOperationsCard.tsx` | 面板「单元操作」：列表 / 试跑 / 运行 / 检查（dryRun 只读健康）/ 添加（预填 `/phone-flow-author`） |
| `skills/phone-flow-author/` | 录制技能：先 list → 开草稿 → 在真机上做一遍 → 保存 → 交给试跑 |

**现在就能用**（服务端重启后）：`GET /api/physical-flows` 看到四条操作（微信两条、抖音两条）→
`POST /:id/learn {serial, points}` 学会坐标 → `POST /:id/run {serial, args, dryRun:true}` 试跑 → 去掉 `dryRun` 真跑。
bot 侧 `phone_flow` 同一套；写新操作走 `phone_flow {action:"draft", op:"begin|step|save"}`（见 §18）。

**P1 还剩**：只有小红书 pack 的实测（骨架已进仓库，未装 App 前标 unverified）。夜间自检已可用：
`node --experimental-strip-types scripts/flows-nightly.ts`（坏了退出码 1，报告落 `physical/flows/health/<date>.json`），
接 cron / 任务计划程序即可。

---

## 21. 已知未竟：微信搜索页对"粘贴"不触发联想（2026-12-04 实测）

全链路修复后（粘贴标志位 `copy_key`、`clipboard_autosync=true`、控制连接存活、`paste-first` 回落 + KEYCODE_PASTE），真机上：

- **粘贴本身成功**：SET_CLIPBOARD 生效（scrcpy 打出 `Device clipboard set`，搜索框像素验证出现"红红火火"四字）；
- **聊天输入框粘贴可用**（消息正文曾进入输入框）；
- **但微信搜索框只认 IME 输入**：剪贴板粘贴不触发 `onTextChanged`，联想列表不出；右侧"搜索"按钮提交后结果页无"联系人"条目（多次坐标尝试、ENTER、按钮提交均未进入联系人聊天）。

结论：`wechat.send_message` 的**搜索步**在这台 MIUI/微信 8.0.80 上需要 IME 级输入（候选词确认），纯 adb/scrcpy 没有剪贴板之外的通道。两条出路：

1. **换入口（首选，待实现）**：不走搜索，改走「通讯录」列表直接点联系人（坐标可学、无 IME 依赖）；
2. 装 ADBKeyBoard：IME 广播输入绕开联想（每台手机装一次，已被否决）。

在此期间，`wechat.send_message` 是"机械可跑但搜索步不落地"的状态，面板如实报告。其余能力（点击、滑动、聊天页输入、朋友圈/抖音流程骨架）不受影响。

## 22. 风控：这一版已经做了的，和还没做的（原 §20）

原则：**流程只解决「少一步截图」，不能顺带把「像人」也省掉。** 所以节奏与位置由引擎统一负责，flow 作者不需要
（也不允许）自己写死延时。

| 措施 | 代码 | 说明 |
|---|---|---|
| 人形停顿 | `flows/natural.ts` | 五种时刻（开 App / 换屏 / 输入前 / 提交前 / 步间）各自一个中位数倍数，log-normal 抽样，8–12% 概率追加 0.8–3.2 s「走神」；中位数取该机型实测 `kinematics.gapMedianMs`，不是常数 |
| 分层加权 | `natural.ts` `TIER_SCALE` | 发布 ×1.25、私信 ×1.0：被盯得越紧的类目越慢，不是越快 |
| 落点抖动 | `natural.pointAt` | 高斯 σ=2.2 px，单次最大 ±12 px：同一按钮每次按在不同像素 |
| 提交前停顿 | `engine.ts` `commitIndex` | 流程里最后一次 tap（发送/发表/申请）前额外停，中位 ×3.6，12% 追加长停顿——人发消息前会犹豫 |
| 已在 App 内不重启 | `engine.ts` launch | 先读焦点；同包名就跳过 `am start`（少一次启动记录，也更像人） |
| 焦点缓存 | `anchor.ts` `readFocus` | 150 ms 内复用；任何手势/启动后 `forgetFocus` 失效——少一次 `dumpsys`，也不让「刚开 App 立刻再读一次」显得机械 |
| 手势间隔 | `physical-screen.ts` `humanGap()` | 批处理步间仍是 log-normal（中位 380 ms）+ 偶发迟疑，不给「零间隔」开关 |
| 配额 | `flows/policy.ts` | content 3/时 10/天、social 20/时 80/天，`limits` 可收紧不能放开到无限 |
| 新通道冷却 | `policy.ts` `CHANNEL_COOLDOWN_MS` | 手机接入 7 天内，每小时/每天配额减半，理由写进报告 |
| 不硬闯风控页 | `engine.ts` | 登录/验证码/未知弹窗只做「停 + 留证」，不猜坐标、不重试第二次 |
| 少留痕的感知 | `anchor.ts` | 运行期不用 `uiautomator dump`（2.3 s 且设备侧留 `app_process`），要文本时才用；默认截图不落盘，只在失败时留证 |
| 审计脱敏 | `flows/*` | 只记 `argsHash` / 长度 / 耗时 / 原因，正文不落盘 |

**还没做（P1/P2，已排在「继续做」里）**：

1. 模板锚点接手一部分 `dump`（进一步减留痕，`detect/template.ts` 已有）。
2. 两次运行之间的间隔 `natural.betweenRunsMs()`（2–8 s）接入队列——现在单次运行之间没有节流，靠人工/上层排队。
3. 账号级冷却（现在只有「手机」维度，没有账号标识）。
4. 时段策略（例如 0:00–7:00 不跑发布类）。
5. 会话态一致（每次都从锁屏开始点会形成固定开头序列，P2 再处理）。

---

## 附录 A：微信三流程的分步表（v1 实测结论，平台化后不变）

### A.1 `wechat.send_message`

```
launch LauncherUI ─190ms→ tap 搜索 ─400→ waitFor focus=FTSMainUI ─190→
text 联系人 ─50→ waitFor 结果里有完整名字 ─2330→ tap 第一条 ─400→
expect focus≠FTSMainUI ─190→ tap 输入框 ─400→ text 正文（粘贴）─50→
until 发送按钮高亮 ─430~600→ tap 发送 ─400→ key back ─120→ key back ─120→ expect focus=LauncherUI
```

失败点：搜不到人（停）、进错群（停）、输入框未获焦（重试一次）、发送未高亮（停，避免空消息）。

### A.2 `wechat.read_unread`

通知快路径 283 ms（前台时通知被清 → 自动回落界面路径）；界面路径每会话 1 次 dump
（`tap 行 → waitFor focusChanged → dump → back`），返回统一 `UnreadDigest`。

### A.3 `wechat.post_moments`

发现 tab → 朋友圈 → 相机 → 从相册 → （有图时 push + rescan + 选第一格）→ 下一步 → 文案 → 发表（**必确认**）。
不可撤回，所以 `confirm: true`。
