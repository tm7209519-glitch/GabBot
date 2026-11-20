# 每个 bot 一台独立电脑（物理机 / 局域网）

> 状态：想法存档，未开始实施。记录 2026-11-16 的讨论结论，供后续排期。
> 目标：每个 bot 控制一台独立电脑，可操作真实软件，且能扛住微信这类风控严格的客户端。

---

## 1. 目标与非目标

**要做的**

- 一个 bot 一台机器，身份隔离（设备、IP、微信账号一一对应）
- 能操作真实 Windows 软件：Office、浏览器、ERP、微信 PC 版
- 主控（本仓库的服务端）通过局域网统一调度，视觉与编排复用现有能力

**不做的**

- 不追求"一台机器跑多个号"（关联封禁风险）
- 不做游戏反作弊对抗（必被识别，且与本项目无关）

---

## 2. 微信的检测面（决定方案取舍）

| 检测点 | 说明 | 现有 cua-driver 方案是否命中 |
|---|---|---|
| 合成输入标记 | `SendInput` / `PostMessage` 的事件带 `LLMHF_INJECTED`，TenProtect 可读 | **命中**，必被识别 |
| 虚拟机 / 沙箱特征 | CPUID hypervisor 位、SMBIOS、MAC 前缀、显卡型号、磁盘序列号 | **命中**（Docker / VM） |
| 远程会话 | `GetSystemMetrics(SM_REMOTESESSION)`，RDP / VNC 会话可判 | **命中** |
| 多账号同设备 / 同 IP | 设备指纹与出口 IP 关联 | 取决于部署 |
| UIA 跨进程读 / 写 | 读树通常不拦；`set_value` 直写会被当成非人输入 | 部分命中 |

结论：**抗微信的关键是输入通道走硬件层**，不是软件优化能绕过去的。

---

## 3. 四个方案

### A. 物理机 + 硬件 HID + 采集卡（推荐用于微信）

每 bot 一台迷你主机（N100 级别）：

- 输入：CH9329 / KMBox / 树莓派 Pico 伪装 USB HID → 操作系统收到真实 USB 设备事件，无 injected 标记
- 视觉：HDMI 采集卡（UVC）抓帧做 OCR / 模板匹配，或用 PiKVM API
- 电源：USB 继电器 / 智能插座，支持远程重启
- 链路：局域网 TCP / 串口
- 成本：约 ¥1200–2500 / 台
- 微信风险：极低，只剩行为节奏需要拟人

### B. PiKVM / JetKVM 成品（A 的买来即用版）

HDMI + USB HID 一体，带 HTTP API，免自焊。约 ¥800–1500 / 台。适合快速起量。

### C. 物理机 + cua-driver（现有方案搬到真机）

cua-driver 装到每台真实 Windows，主控通过 SSH 连。

- 优点：视觉、编排、闸门、录制回放**几乎全部复用**
- 缺点：输入仍是 PostMessage / UIA → 微信风险高
- 适用：Office、浏览器、内部系统这类没有严格反自动化的软件

### D. 虚拟机 + 反检测加固（不推荐）

隐藏 hypervisor 位、伪造 SMBIOS / MAC / 磁盘序列号、改显卡名。技术上可行，但 TP 持续升级，一旦判定封号不可逆；运维成本最高。

---

## 4. 代码落点

### 4.1 target 抽象扩展

现状：`server/container-computer.ts` 的 `Runtime` 只有 `docker | podman | container`；
`server/vps-computer.ts` 已证明"远程 SSH + 每 bot 一个"可行（每 bot 一个 Cua 容器）。

计划新增：

- 新文件 `server/device-computer.ts`，与 `vps-computer.ts` 平级
- `LocalVmTarget` 的语义复用：`key` / `workspaceDir` / `label`，外加设备元数据
  （host、ssh alias、出口 IP、账号标签）
- 配置项挂在 `config.json` 的本地电脑段落旁，例如 `devices: [{ id, host, sshAlias, egressIp, account }]`

### 4.2 MCP 通道：零改动

`gatedLocalComputer()`（`server/local-computer.ts:29`）只要求一个 stdio 命令：

```ts
{ command, args, env, platform, scope: "local-computer" }
```

远程机器直接：

```ts
{ command: "ssh", args: ["bot@192.168.1.21", "cua-driver", "mcp"], env: {}, platform: "win32" }
```

`server/local-computer-proxy.ts` 的闸门、`server/mcp-bridge.ts` 的 gate / journal、
saved steps 全部照用，不需要为远程做特殊处理。

### 4.3 输入后端：新增 HID

能力缺口只有输入：

- 新增 `hid` 输入后端：串口写 CH9329 报文 / KMBox HTTP
- 把 `click` / `type_text` / `press_key` / `hotkey` 映射成 HID 报文
- `get_window_state` 仍用 cua-driver（真机本地）或采集卡 + OCR

接线位置：`server/local-computer-proxy.ts` 的 relay 层，按设备类型选择输入实现。

### 4.4 网络隔离

- 每台机器独立出口（4G 路由或独立宽带），主控到设备只走内网
- IP – 设备 – 账号绑定关系写进 target 元数据，面板可查
- 不要把同一出口 IP 分配给多个微信账号

### 4.5 拟人化层

在 `server/mcp-bridge.ts` 的 gate 里加：

- 打字速度分布（非固定间隔）
- 鼠标移动曲线（贝塞尔 + 过冲）
- 动作之间随机停顿
- 单轮动作数量上限

硬件 HID 仍需拟人化，否则行为风控依然能抓。

---

## 5. 成本 / 风险对照

| 方案 | 微信风险 | 单台成本 | 运维成本 | 复用现有代码 |
|---|---|---|---|---|
| A 物理机 + 硬件 HID + 采集卡 | 极低 | ¥1200–2500 | 中 | 编排层全复用，输入层新写 |
| B PiKVM / JetKVM | 极低 | ¥800–1500 | 低 | 同上 |
| C 物理机 + cua-driver | 高 | ¥1000+ | 低 | 几乎全复用 |
| D 虚拟机加固 | 中高 | 低 | 高 | 全复用 |

---

## 6. 建议的推进顺序

1. **先做 C 的控制平面**：`device` target + 配置 + SSH 接线 + 状态探测 + e2e（可用本机 SSH 环回当 fixture）。
   验证"每 bot 一台真机"的编排、闸门、状态面板，不碰输入层。
2. **再给微信场景单独加 A/B**：HID 输入后端 + 采集卡视觉。此时控制平面已经验证过，只替换输入实现。
3. **隔离纪律**：cua-driver 常驻 + PostMessage 痕迹会污染"干净"设备，微信机器不要和普通软件自动化共用。
4. 面板复用现有 Local VM 的 inventory / 座位池 UI 形态，展示设备–账号–IP 绑定。

---

## 7. 未决问题

- 设备发现：手动配置 host 列表，还是局域网 mDNS / agent 上报？
- 视觉方案：采集卡 OCR 与 cua-driver 读屏混用时的坐标一致性如何保证？
- 账号生命周期：一个微信号绑定一台机器后，换绑策略与冷却期如何定义？
- 采集卡与 HID 的固件差异是否需要在配置里区分型号？
- 成本上限与并发规模：目标是每台机器一个 bot，还是多 bot 轮换共享设备池？

---

## 8. 相关代码索引

| 关注点 | 位置 |
|---|---|
| 本机电脑授权与驱动连接 | `electron/cua.mjs`、`server/desktop-computer.ts` |
| MCP 闸门与工具代理 | `server/local-computer-proxy.ts`、`server/mcp-bridge.ts` |
| 每 bot 一个容器（现有 VM） | `server/container-computer.ts`、`server/local-vm-seats.ts` |
| 远程 SSH 先例（VPS） | `server/vps-computer.ts` |
| 系统提示中的桌面约定 | `server/system-prompt.ts`（`COMPUTER_PARAGRAPH`） |
