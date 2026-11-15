# 真机通道技术设计（低侵入版）

> 目标：在右侧「手机」面板下增加**连接真机**能力，保留现有虚拟安卓机（per-bot ReDroid 容器）不变。
> 约束：对上游 OpenMausBot 的改动面尽可能小，新增能力以新文件承载，与官方更新尽量不重叠。
> 参考方案：`android-automation-design-v2.md`（UHID digitizer 注入 / 节律 / 编舞 / 观测）。

---

## 0. 结论先说

| # | 结论 | 依据 |
|---|---|---|
| 1 | 用户的痛点是**设备指纹**（模拟器被平台风控），不是输入注入指纹。真机接进来就能解决微信操作、视频上传这类人工/半自动任务 | 风控命中 Build/属性/传感器/GPU/运营商，真机天然干净 |
| 2 | 因此 P0 不需要 UHID，**复用项目已有的 scrcpy 5.0.1 镜像+控制通道**即可 | `server/phone-screen/{hub,session,scrcpy-wire}.ts` 已实现，`/api/usb-phones/:serial/stream` 已可用 |
| 3 | 低侵入的支点有三个：`table.ts` 的 ROUTES 表（免改 index.ts 即可挂路由）、`ensureScrcpyServer({source})`（免改代码即可换 server jar）、`createPhoneScreenHub()`（可再建一个独立实例） | 见 §2 证据 |
| 4 | 主方案 P0 只改 **6 个既有文件、约 15 行**，新增 **5 个文件**；P1（bot 绑定）再改 2 行；P2（UHID）全部在新目录内 | 见 §7 施工清单、§8 冲突矩阵 |
| 5 | 真机 ≠ 零风控：`ADB_ENABLED=1` 与 scrcpy 注入的「压力恒 1.0」仍是特征。要抹掉必须走 P2 的 UHID + 关调试位 | 参考方案 §0.3 D1、§7.1 |

**一句话**：先把「真机」当成一条新的设备通道接进来（P0，2 天，解决 80% 痛点），再把参考方案的 UHID/节律/编舞作为这条通道的注入后端（P2，独立目录，零改现有注入代码）。

---

## 1. 需求拆解

需求里其实混了两件事，必须分开做，否则工期和风险都失控：

| 编号 | 能力 | 谁在用 | 依赖注入层吗 | 工期 |
|---|---|---|---|---|
| **A** | 真机连接管理：发现、无线配对、记忆、镜像、触控 | 人在面板上操作（微信、传视频、点按） | 否，scrcpy 自带控制通道够用 | 2 天 |
| **B** | bot 在真机上干活：`android_*` 工具指向真机而非容器 | bot 自动化 | 是，但 P0 用 scrcpy 通道即可跑通 | +1 天 |
| **C** | 低指纹注入：UHID digitizer + 报告节律 + 编舞 | 高频自动化、被风控盯上的号 | 是，这是参考方案主体 | 1–2 周 |

用户原话「做微信操作、上传视频」属于 A + B。C 只有在 A/B 跑起来、且观测到被判定后才需要投入。

---

## 2. 现状盘点（带证据，施工前必读）

| 能力 | 代码位置 | 现状 |
|---|---|---|
| 面板挂载点 | `src/components/ComputerPanel.tsx:1301` | android tab → `AndroidDevicePanel` |
| bot 手机（容器） | `src/components/AndroidDevicePanel.tsx`、`server/android-instances.ts` | 每 bot 一个 ReDroid 容器，`screencap` 轮询 850ms + `adb shell input` |
| 容器状态接口 | `server/routes/android.ts:18-22` | `/api/bots/:id/android/{status,start,stop,frame,input}`，loopback-only |
| 已有 USB 真机通道 | `server/routes/phone-screen.ts:14-56` | `/api/usb-phones` + `/api/usb-phones/:serial/stream`（scrcpy 视频/控制），**只放行 `connection === "usb"`** |
| 真机通道开关 | `server/phone-screen/flag.ts:5` | `features.usbPhoneTakeover` 为 true 才注册，默认关 |
| 桌面 bridge | `electron/android-device.mjs` | 桌面窗口直接 adb，不经 server |
| adb 地址白名单 | `server/drivers/phone-proxy.ts:22-37` | 只认 loopback / `172.31.*`（容器网段），LAN 真机被拒 |
| 输入注入 | `server/phone-screen/scrcpy-wire.ts:81-92` | scrcpy `INJECT_TOUCH_EVENT`，压力恒 `0xFFFF`（参考方案 §0.3 D1 点名的特征） |
| bot 工具的设备 | `server/index.ts:1384` | `PH_ANDROID_SERIAL = androidPhones.serialOf(botId)`，永远指向容器 |
| 路由注册表 | `server/routes/table.ts:27` | `ROUTES` 数组收「无需 index.ts 接线」的模块 —— **低侵入关键** |
| scrcpy jar 来源 | `server/phone-screen/scrcpy-server-file.ts:22-52` | 按 SHA-256 pin 下载；**本地已有同名同 SHA 文件则直接复用** |
| hub 可复用性 | `server/phone-screen/hub.ts:79` | `createPhoneScreenHub({adbPath, serverFile})` 只依赖 adb + jar，对 serial 不做设备校验 |
| 测试底座 | `server/testing/fake-adb.mjs` | 可编排的假 adb（`devices` 文件控制列表），新路由单测直接复用 |

三个可以直接利用的缝：

1. `table.ts` 的 `ROUTES` 数组：模块写进这里就生效，**不用碰 15450 行的 `index.ts`**。
2. `ensureScrcpyServer(dataDir, { source })`：`source` 是 `{version, sha256, url}`，换 jar 只改数据不改代码；且 `stage()` 先比对本地文件 SHA，**把自定义 jar 预置成 `dataDir/scrcpy/scrcpy-server-v<version>` 就能零下载直接使用**。
3. `createPhoneScreenHub()` 是工厂函数，可以为真机通道再建一个独立实例，与现有 `/api/usb-phones` 通道互不影响。

---

## 3. 设计原则（低侵入五条）

1. **能新建文件就不改文件**：真机的连接管理、镜像通道、UI 区块全部独立成模块。
2. **能进 `table.ts` 的 ROUTES 就进**：只有 WebSocket upgrade 必须在 `index.ts` 接线（`upgrades.route()` 只有那里有实例）。
3. **不改共享契约**：`android-instances.ts`、`phone-proxy.ts`、`phone-screen.ts`、`config.ts` 一律不动；真机通道自己解析 `adb devices -l`，自己维护白名单。
4. **不新增全局设置**（`DESIGN.md` §2 明令禁止）：行为自动——adb 可用且发现真机就显示区块，没有就安静空态。不新增 `features.*`。
5. **两条通道并行不互斥**：容器通道（`/api/bots/:id/android/*`）与真机通道（`/api/physical-phones/*`）序列不重叠（容器是 `172.31.x.x:5555`，真机是 USB 序列号或 `192.168.x.x:5555`），可以同时开着。

---

## 4. 架构

```
                      右侧面板 android tab
        ┌───────────────────────────────────────────┐
        │ AndroidDevicePanel（虚拟安卓机，现状不变）   │  ← 容器通道
        │   screencap 850ms + adb shell input        │
        ├───────────────────────────────────────────┤
        │ PhysicalPhoneSection（新增）                │  ← 真机通道
        │   发现 / 无线配对 / 记忆 / 镜像 / 绑定        │
        └───────────────────────────────────────────┘
                 │                    │
     HTTP(JSON)  │                    │  WebSocket(scrcpy H.264 + control)
                 ▼                    ▼
   server/routes/physical-phones.ts   server/routes/physical-screen.ts
                 │                    │
                 ▼                    ▼
   server/physical-phones.ts     createPhoneScreenHub()（第二个实例）
     ├─ 注册表 physical-phones.json    ├─ openPhoneSession()  复用
     ├─ adb 探测/配对/连接/断开         └─ scrcpy-wire.ts      复用
     └─ bot 绑定（P1）
                 │
                 ▼
            adb server（本机单例，容器与真机共用）
                 │
        ┌────────┴────────┐
        ▼                 ▼
   真机（USB/WiFi）   ReDroid 容器（现状不变）
```

数据流（镜像）：

1. 面板打开真机 → `GET /api/physical-phones` 拿列表（`adb devices -l` + 注册表合并）。
2. 点「镜像」→ 前端开 `ws /api/physical-phones/:serial/stream`。
3. 服务端 `hub.watch(serial, viewer)` → `openPhoneSession()` 在手机上拉起 scrcpy-server → 视频帧按组播给 viewer。
4. 触控 → `hub.input()` → scrcpy 控制消息（压力恒满，P2 才换 UHID）。

---

## 5. 契约

### 5.1 HTTP

全部 loopback-only（与 `androidAllowed()` 同一判定：`auth.kind === "loopback" && auth.trust !== "service"`）。

| 方法 | 路径 | 作用 | 备注 |
|---|---|---|---|
| GET | `/api/physical-phones` | 真机列表 | `adb devices -l` ∩ 白名单 ∪ 注册表记忆项；含 `state`、`model`、`android`、`boundBotId` |
| POST | `/api/physical-phones/connect` | USB 已授权设备登记 / 无线 `adb connect` | body `{serial}` 或 `{host, port}` |
| POST | `/api/physical-phones/pair` | 无线调试配对 | body `{host, port, code}` → `adb pair` 后再 `adb connect` |
| DELETE | `/api/physical-phones/:serial` | 断开并从注册表移除 | 无线额外 `adb disconnect` |
| POST | `/api/physical-phones/:serial/label` | 改名（显示用） | 可选，P1 |
| POST | `/api/bots/:botId/physical-phone` | 把真机绑定给 bot | body `{serial}`；`{serial: null}` 解绑 |
| GET | `/api/physical-phones/:serial/status` | 单机状态（面板轮询） | 含 `ready`、`unauthorized`、`offline` |
| WS | `/api/physical-phones/:serial/stream` | scrcpy 视频 + 控制 | 消息格式与 `/api/usb-phones/:serial/stream` 完全一致 |

### 5.2 注册表 `data/physical-phones.json`

```jsonc
{
  "phones": [
    {
      "serial": "R58M12ABCDE",          // adb serial，唯一键
      "link": "usb",                     // usb | wifi
      "label": "Pixel 8（工作号）",       // 显示名，可空
      "address": null,                   // wifi 时为 "192.168.1.23:5555"
      "pairedAt": "2026-11-15T12:00:00.000Z",
      "lastSeenAt": "2026-11-15T12:30:00.000Z",
      "boundBotId": null                 // P1：绑定给哪个 bot
    }
  ]
}
```

- 文件读失败 → 视为空表（与 `android-instances.ts:89` 的 `readRegistry` 同样的容错策略）。
- 只有注册表里出现过的无线地址才进白名单；**不做 LAN 全放开**（`phone-proxy.ts` 的安全边界保持原样）。

### 5.3 wire 类型（`shared/physical-phones.ts`）

```ts
export type PhysicalLink = "usb" | "wifi";

export type PhysicalPhone = {
  serial: string;
  link: PhysicalLink;
  label?: string;
  address?: string;
  state: "device" | "unauthorized" | "offline" | "unknown";
  model: string;
  android?: string;
  boundBotId?: string;
};

export type PhysicalPhonesAnswer = {
  available: boolean;
  reasonCode?: "adb-unavailable" | "adb-failed";
  message?: string;
  phones: PhysicalPhone[];
};

export type PairRequest = { host: string; port: number; code: string };
```

---

## 6. 面板 UI

落点：`AndroidDevicePanel` 底部（「关于这个助手的手机」卡片之后），标题「连接真机」。

```
┌ 连接真机 ─────────────────────────────────┐
│ ● Pixel 8 · Android 14 · USB      镜像 移除 │
│ ○ 192.168.1.23:5555 · WiFi 未连接   连接    │
│                                            │
│ 无线调试（Android 11+）                     │
│ [IP:端口        ] [配对端口  ] [6 位配对码] │
│ [ 配对并连接 ]                              │
│                                            │
│ [ ] 让这个助手使用这台真机（替换虚拟安卓机）  │
└────────────────────────────────────────────┘
```

规则（对齐 `DESIGN.md`）：

- **安静**：没有真机时只有一行「没有检测到真机」+ 一段折叠的「怎么开无线调试」说明，不占屏。
- **无新设置**：不做全局开关，不做 `features.*`；有没有真机由 adb 说话。
- **每个状态都设计**：`unauthorized`（提示手机上点「允许 USB 调试」）、`offline`（提示重新插线）、`adb-unavailable`（提示装 platform-tools）、配对失败（保留输入，给出 `adb pair` 原始错误）。
- **不抢焦点**：镜像开启后复用 `PhoneScreenPanel`（含「接管 / 交回」按钮），与现有 USB 面板行为一致。
- 文案追加到 `src/locales/*.json`（`computer.android.physical.*`），只追加 key，不改已有行。

---

## 7. 施工清单

### 7.1 新增文件（5 个，永不与上游冲突）

#### ① `shared/physical-phones.ts`
上面 §5.3 的类型。纯类型，无运行时依赖。

#### ② `server/physical-phones.ts`
连接管理器。职责：注册表读写、adb 探测、配对/连接/断开、bot 绑定、串行化。

```ts
export interface PhysicalPhonesDeps {
  dataFile?: string;                       // 默认 DATA_DIR/physical-phones.json
  adb?: (args: string[], opts?: { timeoutMs?: number }) => Promise<Buffer>;  // 默认 runAdb
  adbPath?: () => string | null;           // 默认 resolveAdbPath
  now?: () => number;
}

export function createPhysicalPhones(deps: PhysicalPhonesDeps = {}) {
  return {
    /** adb 可见 ∩ 注册表白名单，合并记忆项；不可用设备也返回，带 state。 */
    list(): Promise<PhysicalPhone[]>,
    /** USB 已授权设备登记进注册表。 */
    adopt(serial: string): Promise<PhysicalPhone>,
    /** 无线配对：adb pair 后 adb connect，成功才写注册表。 */
    pair(request: PairRequest): Promise<PhysicalPhone>,
    /** adb connect 一个已配对过的地址。 */
    connect(address: string): Promise<PhysicalPhone>,
    /** 断开（无线额外 adb disconnect）并移出注册表。 */
    remove(serial: string): Promise<void>,
    /** 该 serial 是否属于本机授权范围（真机通道自己的白名单）。 */
    known(serial: string): boolean,
    /** P1：bot 绑定的真机 serial；未绑定返回 null。 */
    serialFor(botId: string): string | null,
    bind(botId: string, serial: string | null): Promise<void>,
  };
}
```

关键实现约束：

- `adb pair` / `adb connect` 必须**串行**（`adb` 本身可并发，但配对窗口只有几十秒，两个并发配对会互相踢掉）；用单飞 Promise 串行化。
- 超时：`pair` 20s，`connect` 8s，`devices` 6s；失败把 `adb` 的 stderr 原文带回去（面板要显示）。
- 校验：`host` 必须是 IPv4/IPv6 字面量或 `*.local`，`port` 1..65535，`code` 必须是 6 位数字 —— 在路由层做，管理器只接已校验的值。
- 注册表写入走项目已有的原子写（`server/atomic.ts` 的 `writeFileAtomic`），避免半截 JSON。

#### ③ `server/routes/physical-phones.ts`
路由。仿 `server/routes/android.ts` 的结构：`createPhysicalPhonesRoutes(phones)` 返回 `RouteHandler`，只匹配 `/api/physical-phones`、`/api/bots/:id/physical-phone`；鉴权复用 `androidAllowed(auth)`（从 `routes/android.ts` 导入，1 行 import，不改它）。

注册方式二选一（**推荐 a**）：

- **a. 进 `table.ts` 的 ROUTES**：`ROUTES` 里加一行 `physicalPhoneRoutes`。零 `index.ts` 改动。代价：管理器实例要在这个模块内部创建（模块级单例）。
- b. `index.ts` 里 `ROUTES.push(createPhysicalPhonesRoutes(...))`：依赖注入更干净，但改 1 行巨文件。

选 a：真机管理器本身就是单例（注册表 + 进程内状态），模块级单例是合理的，换来零改 `index.ts`。

#### ④ `server/routes/physical-screen.ts`
真机镜像通道。**自建一个 hub 实例**，与现有 `/api/usb-phones` 完全隔离。

```ts
export function createPhysicalScreenRoutes(deps: {
  upgrades: Upgrades;
  hold: PhoneHold;                 // 可与 index.ts 的 phoneHold 共用，P1 建议共用
  dataDir: string;
  known(serial: string): boolean;  // 来自 physical-phones
}): { route: RouteHandler; holdChanged(held: boolean): void; closeAll(): Promise<void> };
```

- 路径：`/api/physical-phones/:serial/stream`（正则 `/^\/api\/physical-phones\/([\w.:-]{1,64})\/stream$/`）。
- 校验链：`known(serial)` → `adb -s serial get-state` 为 `device` → 再 `hub.watch()`；`unauthorized` 回 409 并给出「解锁手机并允许 USB 调试」。
- 视频/控制消息格式完全复用 `server/phone-screen/scrcpy-wire.ts`（`control.touch/key/text/paste`），前端直接复用 `src/lib/phone-stream-client.ts` 与 `src/components/PhoneScreenPanel.tsx`。
- 必须改 `server/request-auth.ts` 一行：把新 stream 路径加进 `mutatingPublicRoute()` 的 WebSocket 豁免（现在只认 `/api/usb-phones/:serial/stream`）。这是**安全相关的一行**，见 §8。
- `index.ts` 接线 1 行：`physicalScreen.upgrades.route((path) => SCREEN.test(path))` 与 `ROUTES.push(physicalScreen.route)`。

#### ⑤ `src/components/PhysicalPhoneSection.tsx`
面板区块 + 数据 hook。

```tsx
export function usePhysicalPhones(): PhysicalPhonesAnswer & { scanned: boolean } {
  // GET /api/physical-phones，2s 轮询，页面不可见时停（复用 usePageVisible）
}

export function PhysicalPhoneSection({ botId }: { botId: string }) {
  // 列表 / 配对表单 / 镜像（PhoneScreenPanel）/ 绑定开关
}
```

- 轮询节奏与 `useAndroidUsbDevices` 一致（2s，`pageVisible` 时）。
- 镜像区域复用 `<PhoneScreenPanel serial={...} name={...} />`，**不复制一份触控逻辑**。
- 绑定开关调 `POST /api/bots/:botId/physical-phone`。

### 7.2 改动既有文件（6 处，合计约 15 行）

| # | 文件 | 改动 | 行数 | 冲突概率 |
|---|---|---|---|---|
| 1 | `server/routes/table.ts` | `ROUTES` 数组加 `physicalPhoneRoutes`；顶部加 1 行 import | 2 | 低（数组是追加式） |
| 2 | `server/index.ts` | ① `import { createPhysicalScreenRoutes }`；② `physicalScreen` 实例 + `upgrades.route(...)` + `ROUTES.push(...)` | 3 | 中低（新增独立段落，不夹在已有逻辑里） |
| 3 | `server/request-auth.ts` | `mutatingPublicRoute()` 里加一条 stream 正则豁免 | 1 | 低 |
| 4 | `src/components/AndroidDevicePanel.tsx` | import + 末尾渲染 `<PhysicalPhoneSection botId={botId} />`；`if (!selected)` 分支改为渲染真机区块 | 3 | 低（文件独立、改动集中在末尾） |
| 5 | `src/components/computer-panel-tabs.ts` | `useAndroidTabFallback` 增加「真机在线则不回退」判定 | 3 | 低 |
| 6 | `src/components/ComputerPanel.tsx` | 传真机在线状态给 fallback（1 行调用点） | 1 | 中（87KB 大文件，但只动一处调用） |
| 7 | `src/types/ogb.d.ts` | 文件末尾追加 `PhysicalPhone` 等类型（纯追加） | 0 改动 | 无 |
| 8 | `src/locales/*.json` | 追加 `computer.android.physical.*` key | 纯追加 | 低 |

> 为什么第 5/6 条必须有：`useAndroidTabFallback`（`computer-panel-tabs.ts:62`）在「容器无设备」时会把 android tab 踢回 computer。如果 bot 的容器没启动、只插了一台真机，用户刚点进 android tab 就会被弹走，真机区块根本看不到。这是必须补的一处。

### 7.3 明确**不动**的文件

`server/android-instances.ts`、`server/drivers/phone-proxy.ts`、`server/routes/android.ts`、`server/phone-screen/*`、`server/config.ts`、`server/routes/phone-screen.ts`、`src/components/ComputerPanel.tsx` 的其余部分。

---

## 8. 与官方更新的冲突面

| 维度 | 数值 |
|---|---|
| 新增文件 | 5 个（`shared/` 1、`server/` 2、`server/routes/` 2、`src/components/` 1）→ **0 冲突** |
| 改动既有文件 | 6 个，共约 13 行代码 + 若干 JSON key |
| 最大单文件改动 | `index.ts` 3 行（该文件 15450 行，占 0.02%） |
| 冲突高发区（容器/手机核心逻辑） | 一个都没碰 |

降低冲突的六条操作规则：

1. **改动集中在文件末尾或追加式数组**（`ROUTES`、`ogb.d.ts` 末尾、`AndroidDevicePanel` 末尾），减少与上游同区域编辑重叠。
2. **不重排、不格式化、不顺手改注释**：`git diff` 只有新增行，合并时能自动解决。
3. **新逻辑不 import 上游内部私有符号**，只用已导出的公开函数（`createPhoneScreenHub`、`ensureScrcpyServer`、`runAdb`、`androidAllowed`）。上游改内部实现时我们不受影响。
4. **不新增 `features.*` 开关**（上游 `config.ts` 的 zod schema 是集中热点，且 `DESIGN.md` §2 禁止）。
5. **`request-auth.ts` 的一行**用独立 `if` 追加，不修改相邻条件，避免与上游的鉴权重构撞行。
6. **上游更新后自检清单**：`pnpm typecheck` + 真机区块单测 + §11 的手工验收；`index.ts` 若被上游大改，只需要重新插入那 3 行（用 `ROUTES.push(createPhysicalScreenRoutes` 作锚点搜索）。

---

## 9. 关键流程

### 9.1 USB 真机（Android 全版本）

1. 手机开「开发者选项 → USB 调试」，插线。
2. 手机上点「允许 USB 调试」（可勾「始终允许」）。
3. 面板 `GET /api/physical-phones` → `adb devices -l` 出现该 serial，`state=device`。
4. 点「镜像」→ WebSocket → scrcpy 拉起 → 画面 + 触控可用。
5. 首次镜像成功时写入注册表（`link: usb`，`adopt`），下次启动直接显示为「已知设备」。

失败态：`unauthorized`（没点允许）、`offline`（线松/驱动）、`no permissions`（Linux udev，Windows 少见）—— 三种都在面板给出对应句子，不吞错误。

### 9.2 无线真机（Android 11+，`adb pair`）

手机：开发者选项 → 无线调试 → 使用配对码配对。屏幕给两个东西：

```
IP 地址和端口：192.168.1.23:41234   ← 配对端口（临时）
6 位配对码：123456
```

1. 面板填「配对端口 + 配对码」→ `POST /api/physical-phones/pair`。
2. 服务端：`adb pair 192.168.1.23:41234 123456` → 成功后 `adb connect 192.168.1.23:5555`（连接端口通常是 5555，但**不要写死**：配对成功后先 `adb devices -l` 里找该 IP 的 `_adb-tls-connect` 项，拿不到再用 5555）。
3. 写注册表（`link: wifi`，`address` 入白名单）。
4. 之后每次开机只需 `adb connect`（同网段），面板显示「已记忆，点连接」。

注意：

- **配对端口与连接端口不同**，UI 必须分开两个输入框；只填一个是最常见的踩坑。
- 无线真机 serial 形如 `192.168.1.23:5555`，与容器 `172.31.x.x:5555` 不冲突。
- `adb pair` 的配对码窗口约 30–60 秒，过期要重新点手机上的配对。

### 9.3 让 bot 用真机（P1）

现状：`index.ts:1384` 把 `PH_ANDROID_SERIAL` 固定为容器 serial。改动：

```ts
phoneEnv: (botId) => ({
  PH_ANDROID_SERIAL: physicalPhones.serialFor(botId) ?? androidPhones.serialOf(botId),
  PH_ANDROID_START_URL: `http://127.0.0.1:${PORT}/api/bots/${encodeURIComponent(botId)}/android/start`,
}),
```

**只改这一行**（同一个对象字面量内）。USB 真机到这一步就能用（`phone-proxy.ts:158` 的 `isUsable` 已放行 usb）。

无线真机还需要 `phone-proxy.ts` 一行：

```ts
function isUsable(device: Device) {
  if (device.serial === ownSerial()) return true;   // ← 新增：bot 被显式指定的那台（可能是无线真机）
  if (device.connection === "usb") return true;
  if (device.connection === "network") return isLocalSerial(device.serial);
  return false;
}
```

这不是放开 LAN：只有环境变量显式指定的那一个 serial 被放行，其它 LAN 地址仍被拒。安全性由「谁能写 PH_ANDROID_SERIAL」决定——即服务端自己。

副作用提醒：bot 一旦绑定真机，`read_screen` 等工具会走 `uiautomator dump`（`phone-proxy.ts` 的 a11y 路径）。参考方案 §4.1 明确指出 a11y dump 会在设备侧留 `app_process` 进程、暴露 9008 端口、无障碍事件流对目标 App 可见。**对微信这类强风控目标，绑定真机时应优先用截图类工具，a11y 工具保留但标注风险**（这是 P2 感知层要解决的）。

---

## 10. 与参考方案 v2 的映射

参考方案的分层（注入后端 / 节律 / 编舞 / 感知 / 观测）落到本项目：

| 参考方案 | 本项目落点 | 阶段 |
|---|---|---|
| TouchBackend 接口 + Caps | `server/physical/inject/types.ts`（新） | P2 |
| UHID-D 描述符 + 80B 报告编码 | `server/physical/inject/uhid.ts`（新，纯函数） | P2 |
| ReportClock（节律/丢报/漂移） | `server/physical/inject/clock.ts`（新） | P2 |
| 编舞（min-jerk + 单侧贝塞尔 + OU + 过冲回拉） | `server/physical/inject/choreography.ts`（新，纯函数） | P2 |
| 分档策略（content/social/tx） | `server/physical/inject/policy.ts`（新） | P2 |
| 感知（screencap + 模板，禁 a11y） | `server/physical/perception.ts`（新） | P2 |
| 观测闭环（探针/2σ/止损） | `server/physical/probe.ts`（新） | P3 |

### 10.1 P2 如何零改动接入 UHID

三个既有缝正好够用：

1. **换 jar**：把 `ournotes-autoplay` 的魔改 server（MIT，UHID digitizer 版）预置成 `DATA_DIR/scrcpy/scrcpy-server-v<它的版本号>`，并在新文件里 pin 它的 SHA-256：
   ```ts
   const UHID_SERVER = { version: "…", sha256: "…", url: "https://…" };
   await ensureScrcpyServer(DATA_DIR, { source: UHID_SERVER });
   ```
   `scrcpy-server-file.ts:35` 先比对本地文件 SHA，命中就直接用，**不下载、不改代码**。
2. **发自定义消息**：`PhoneSession.send(message: Buffer)`（`session.ts:22`）接受任意字节，UHID 的 `UHID_CREATE=12 / UHID_INPUT=13 / UHID_DESTROY=14` 直接写进去，**不改 `session.ts` / `scrcpy-wire.ts`**；编码器写在 `server/physical/inject/uhid.ts`。
3. **独立 hub**：真机通道本来就自建 hub，P2 只需把它的 `serverFile` 换成上面的 UHID jar，并把 `input()` 从 `control.touch()` 换成「编舞 → ReportClock → UHID_INPUT」。容器通道完全不受影响。

### 10.2 参考方案里必须照抄的三条硬约束

1. **报告描述符必带压力/宽度/高度三轴**，否则 `getPressure()` 恒 1.0，是注入的招牌特征（§0.3 D1）。现在 scrcpy 通道就是压力恒 `0xFFFF`（`scrcpy-wire.ts:90`）。
2. **时间抖动下沉到注入层**，planner 的 sleep 抖动不会传递到 `eventTime`（§0.3 D3）。
3. **感知不用 uiautomator2 / a11y dump**（§0.3 D2）——这条与现状冲突，见 §9.3 的副作用提醒。

### 10.3 参考方案里要打折的地方

- **AOA 档**（§2.3）对「手指触摸」目标只是「隐蔽版 D 档」，不是 S 档，不建议投入。
- **`bootstrap_then_off`**（§7.1）在本项目不可用：scrcpy 依赖 adb，关掉调试位 = 断流。真机通道只能在 `accept` 与「P2 的 UHID + 关调试」之间二选一。
- **免 root 档放弃传感器一致性**（§0.3 D4）：微信这类目标若做 IMU 交叉验证，免 root 无解，止损线在 §10.2 的 Kill criteria。

---

## 11. 验收

### 11.1 单测（隔离 fixture，不碰用户数据）

- `server/routes/physical-phones.test.ts`：用 `server/testing/fake-adb.mjs` 的 `devices` 文件编排列表；覆盖 `available/reasonCode`、非法 host/port/code 拒绝、非 loopback 403、配对失败保留输入、注册表容错（坏 JSON → 空表）。
- `server/physical-phones.test.ts`：注册表读写、`known()` 白名单、`serialFor()` 绑定、串行化（两次并发 `pair` 只跑一次 adb 序列）。
- `src/components/PhysicalPhoneSection.test.ts`：空态、`unauthorized`、配对表单校验、绑定开关调用的路径。
- `server/routes/physical-screen.test.ts`：参照 `phone-screen.test.ts` 的写法（假 adb + 假视频），覆盖未授权 serial 404、`unauthorized` 409、控制消息回显。

命令：

```sh
pnpm vitest run server/routes/physical-phones.test.ts server/physical-phones.test.ts \
  server/routes/physical-screen.test.ts src/components/PhysicalPhoneSection.test.ts
pnpm typecheck
```

### 11.2 手工验收（真机，必须做，单测不能代替）

```sh
adb devices -l                        # 真机 serial 出现且 state=device
adb -s <SERIAL> shell getprop ro.build.version.release
adb -s <SERIAL> shell getprop ro.product.model
```

面板上逐项确认：

1. USB 插入 → 区块出现该机，型号/Android 版本正确。
2. 点「镜像」→ 画面在 3 秒内出现，能滑动、能点、能输入。
3. 拔线 → 面板转「已断开」，不报红错、不卡死。
4. 无线配对 → 配对成功后 `adb devices -l` 出现 `<ip>:5555`；重启 app 后仍在「已记忆」列表，点「连接」能回来。
5. 绑定到 bot → 该 bot 的 `android_*` 工具作用在真机上（用一个可识别的动作验证：真机装一个只有真机有的 App，让 bot `read_screen`/点击它）。
6. 虚拟安卓机通道未受影响：把绑定解掉，容器面板仍能启动、镜像、操作。

证据留存：`adb devices -l` 输出、面板截图、scrcpy 会话期间的 `adb shell dumpsys input | grep -A3 <serial>`（P2 才需要压力/总线字段）。

---

## 12. 排期

| 阶段 | 内容 | 工时 | 交付判据 |
|---|---|---|---|
| **P0** | 注册表 + 路由 + 真机镜像通道 + 面板区块（USB + 无线配对） | 2 天 | §11.2 的 1–4、6 全过 |
| **P1** | bot 绑定（`PH_ANDROID_SERIAL` 解析 + 无线 `isUsable` 一行）+ 标签/记忆完善 | 1 天 | §11.2 的第 5 条过 |
| **P2** | UHID 注入后端（描述符/编码/节律/编舞/分档）+ 截图感知 | 8–12 天 | 参考方案 §12.1 对照表达标（`deviceId>0`、压力方差 >1e-3、间隔 CV 0.08–0.15） |
| **P3** | 观测闭环（探针矩阵、2σ、止损） | 持续 | 参考方案 §8 |

P0 的关键风险不是代码，是**手机侧设置**（USB 调试授权、无线配对窗口、厂商 ROM 的额外开关如小米的「USB 调试（安全设置）」）。面板的文案要把这几种情况说清楚，否则会被当成"功能坏了"。

---

## 13. 风险登记

| 风险 | 层 | 处置 |
|---|---|---|
| 真机被风控（`ADB_ENABLED=1`、压力恒 1.0） | 注入/环境 | P0 只做人工/半自动；自动化高频场景走 P2 UHID；参考方案 §7.1 三选一策略 |
| 无线真机 `adb pair` 失败（配对码过期 / 端口填错） | 交互 | UI 分两个端口输入框 + 显示 adb 原文错误 + 保留已填值 |
| 上游大改 `index.ts` / `request-auth.ts` | 合并 | 改动只有 3 行 + 1 行，锚点式重插（§8 第 6 条） |
| 容器与真机同时被操作 | 并发 | P0 阶段 bot 只绑容器、真机只给人用，天然不冲突；P1 起共用 `phoneHold`（`index.ts:2095` 已存在），`phoneGate` 生效 |
| 真机 a11y 工具留痕 | 感知 | P1 起对绑定真机的 bot 优先截图类工具；P2 上模板/OCR |
| 用户机器没有 adb | 环境 | `reasonCode: "adb-unavailable"` + 一句「安装 Android platform-tools」，与现有 `usbSubtitle` 文案一致 |

---

## 附：与方案 B 的对比（复用现有 USB 通道）

如果只想要最快落地，可以不做独立通道，改为「让真机出现在 `/api/usb-phones` 列表里」：

- 改 `server/routes/phone-screen.ts:51` 的过滤（`connection === "usb"` → `usb || known(serial)`），`index.ts` 传 `known`；
- 依赖 `features.usbPhoneTakeover = true`（现有开关，用户手动打开）；
- 省掉 `server/routes/physical-screen.ts` + `index.ts` 的 upgrade 接线。

| | 方案 A（独立通道，本文主推） | 方案 B（复用 USB 通道） |
|---|---|---|
| 新增文件 | 5 | 4 |
| 改核心通道文件 | 0 | 1（`phone-screen.ts`，3 行） |
| 受 `usbPhoneTakeover` 开关影响 | 否 | 是 |
| P2 换 UHID jar 的隔离性 | 好（只影响真机通道） | 差（会同时影响 USB 真机通道） |
| 与上游冲突面 | 略大（多 1 个文件、`index.ts` 多 2 行） | 略小 |

选 A 的理由：P2 的 UHID 改造需要一个**可以独立换 jar、独立换注入后端**的通道，B 会把容器/真机/UHID 三种东西塞进同一条通道，后期拆不动。
