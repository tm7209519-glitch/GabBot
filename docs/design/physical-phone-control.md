# 真机控制：技术方案与实施记录

> 记录 date：2026-11-21　设备：Redmi K60E（`22122RK93C`，mt6895，Android 14 / HyperOS V816）
> 定位：**已落地的实现 + 真机实测结论 + 未做项的完整交代**。设计推演过程见 [`physical-phone-design.md`](physical-phone-design.md)，
> 本文只写"代码里现在是什么、为什么是这样、当时怎么验的"。

---

## 1. 现在是什么水平

右侧面板的「真机」区块可以把一台 USB 真机接进来，镜像、触控、绑给某个助手；助手在真机上做的每一个
点击和滑动都由**编舞层**生成，不再是 `adb shell input` 的直线。

| 维度 | 状态 |
|---|---|
| 真机连接 / 记忆 / 改名 / 绑定 / 冷却提示 | ✅ |
| 镜像（scrcpy H.264 流） | ✅ 实测 177 帧 / 1.4 MB |
| 助手手势走编舞 | ✅ 实测 `200 {"ok":true}` / 2.2 s / 屏幕 MD5 变化 |
| 压力包络 / 报告节律 / 补帧 | ✅ 已开 |
| 接触面积（`getTouchMajor`） | ✅ 自编 server 已上线（值本身无法从外部验证） |
| 能力探测 + 参数分层 + 降级 | ✅ 每台机自己回答 |
| 标定（机型 fit） | ✅ 机制通，样本仍薄 |
| UHID digitizer | ❌ 这台 ROM 上不成立，见 §5 |
| 观测闭环 | ⏸ 未接（缺真实数据） |

**综合评估**：相对"模拟器 + adb"大约从 25 分提到 80 分（100 = 免 root 不可能达到）。剩下的 20 分是
`ADB_ENABLED=1`、输入设备枚举、IMU 一致性，都要 root 或物理手段。

---

## 2. 架构

```
┌─ 助手工具（MCP 子进程）        server/drivers/phone-proxy.ts
│    tap / tap_text / swipe / type_text
│        │  优先 POST，任何失败都回退 adb shell input
│        ▼
├─ HTTP 层                      server/routes/physical-screen.ts
│    POST /api/physical-gesture/:botId   {type: tap|swipe|text}
│        │
│        ▼
├─ 编排层（纯函数，可单测）       server/physical/
│    inject/choreography.ts   min-jerk + 单侧贝塞尔 + OU 抖动 + 过冲回拉
│    inject/pressure.ts       压力包络（20ms 上升沿、抬前 35ms 衰减）
│    inject/clock.ts          ReportClock（扫描率漂移 + 逐帧抖动 + 偶发丢报）
│    inject/sender.ts         playTouchSpecs（单调累加器调度）
│    inject/touch-message.ts  32 字节 INJECT_TOUCH_EVENT（含压力轴）
│        │
│        ▼
├─ 通道层                       scrcpy control socket
│    hub.sendRaw(serial, message)
│        │
│        ▼
└─ 设备层
     ├─ 官方 scrcpy-server 5.0.1        面积轴恒 0
     └─ 自编 scrcpy-server-omb-size     面积轴由压力推导  ← 现在用这个
```

**三条注入路径的区别**（这个区分很重要）：

| 谁在操作 | 走什么 | 指纹 |
|---|---|---|
| 人拖鼠标镜像 | `createTouchStream`（实时转发 + 补帧） | 压力/节律有，但**轨迹是鼠标形状** |
| **助手工具** | **`physicalScreen.gesture()` → 编舞** | **形状/压力/节律都对** |
| 任何回退 | `adb shell input` | 最差：一命令一进程、压力恒定、直线 |

> 既然真人要操作就直接拿手机了，人工镜像只用于"看着和纠偏"，所以优化重心全在助手那条。

---

## 3. 做了哪些优化（逐项：问题 → 方案 → 证据）

### 3.1 压力轴：从恒 1.0 到有包络

- **问题**：`scrcpy-wire.ts` 的 `control.touch()` 把 pressure 写成常量 `0xFFFF`，`MotionEvent.getPressure()`
  对所有触摸返回 1.0。这是参考方案点名的第一号招牌特征。
- **方案**：`inject/touch-message.ts` 自己编码 32 字节，压力来自 `pressureAt()` / `livePressure()`：
  20 ms smoothstep 上升沿到 0.86–0.95，平台期 ±3% 呼吸，抬指前 35 ms 衰减到 0.35 倍，抬指发 0。
- **证据**：单测逐字节钉住布局（偏移 22 的压力、up 时为 0、坐标钳位）。

### 3.2 报告节律：从固定间隔到 CV 0.08–0.15

- **问题**：前端 rAF 60 Hz 转发，间隔方差接近 0，是节拍器特征。
- **方案**：`inject/clock.ts` 的 `ReportClock`——扫描率在 ±4% 漂移、逐帧抖动 8%、约 1% 概率丢报
  （丢报表现为 1.8–2.2 倍的长间隔，而不是更快的补一帧）。
- **证据**：2000 次采样断言 CV 落在区间；`playTouchSpecs` 用**单调累加器**（`due += interval`）而不是
  `now + interval`，否则迟到会被摊进每个间隔、CV 被压到 0。

### 3.3 轨迹：从直线到人手形状

- **问题**：`planSwipe` 写了但**没有任何生产路径调用**（`grep` 证实：只有测试）。
- **方案**：`physicalScreen.gesture()` 接上——
  - `planPress()`：手指不动的按压，压力轴干活
  - `planSwipeWithOvershoot()`：min-jerk 速度剖面（慢起-快中-慢收）+ 单侧贝塞尔弯曲 + OU 相关抖动 +
    长滑动先冲过头再拉回
- **证据**：单测断言**单帧位移 P95 ≤ 59 px @120 Hz**（这条抓的是"漏乘 `frac` 会让主运动超速 1.4 倍"的回归）。
- **真机证据**：`200 {"ok":true}` / 2.2 s / 前后截图 MD5 不同。

### 3.4 补帧：60 Hz 输入变 120 Hz 报告

- **方案**：`createTouchStream().move()` 在上一帧与当前帧之间插一个中点，单帧位移减半。
- **注意**：补帧只让位移更细，**不改轨迹形状**——鼠标还是鼠标。

### 3.5 文本：从逐字符到一次粘贴

- **问题**：`typePhoneText` 只对纯 ASCII 走 `input text`；中文要 ADBKeyBoard，没装就报错，助手于是退回
  逐字符 `keyevent`（用户反馈"打字一个个敲"）。
- **方案**：`type_text` 先走 server 的 `textMessage()`（scrcpy 剪贴板 `SET_CLIPBOARD` + paste），
  一条消息搬整个字符串，任意 UTF-8；失败才回退旧输入法。
- **证据**：`200 {"ok":true}` / 2.46 s（含等画面的时间，粘贴本身是毫秒级）。

### 3.6 接触面积：换自编 server

- **问题**：官方 `injectTouch` 把 `PointerCoords.size` 和 `AXIS_TOUCH_MAJOR` 都留成 0，真实 digitizer
  从不会这样报。目标只要判断"面积恒零"就能分开。
- **方案**：改 scrcpy server 的 `Controller.injectTouch`，面积由压力推导，单指时设置：

```java
if (action != MotionEvent.ACTION_UP && pointerCount == 1) {
    MotionEvent.PointerCoords contactCoords = pointerCoords[0];
    Size screen = position.getScreenSize();
    float contact = Math.min(1f, 0.03f + 0.09f * Math.max(0f, pressure));
    contactCoords.size = contact;
    contactCoords.setAxisValue(MotionEvent.AXIS_SIZE, contact);
    contactCoords.setAxisValue(MotionEvent.AXIS_TOUCH_MAJOR, contact * Math.min(screen.getWidth(), screen.getHeight()));
}
```

  **为什么只处理单指**：`pointersState.update()` 会重排指针数组，原来的 `pointerIndex` 多指时不再指向这根手指。
- **构建**：见 §6。
- **产物**：`third_party/physical-phone/scrcpy-server-omb-size.jar`（96 KB，SHA-256
  `2f213e5da2d2ab3b680f966e7437f4d637410bf6b6296784106ae7da8a56815e`）。
- **接入**：`physical-screen.ts` 的 `thisLanesServer()` 先找 `<data dir>/scrcpy/scrcpy-server-omb-size`，
  没有就回退官方 jar——**换台没有这个文件的机器照样能跑，只是少这一轴**。
- **证据**：运行中会话的 `/proc/<pid>/cmdline` 显示
  `CLASSPATH=/data/local/tmp/openmausbot-scrcpy-7a6d2720/scrcpy-server.jar`，而该会话创建于装好自编 jar 之后。
  **边界**：`getTouchMajor()` 的具体值无法从外部验证（`injectInputEvent` 不经过 evdev，`getevent` 看不见），
  只能由目标 App 读或写自检 App。

### 3.7 能力探测 + 参数分层：一套代码适配所有安卓机

- **问题**：为一台机器调参是死路，但"零配置通吃"也不存在。
- **方案**：
  - `physical/device-profile.ts`：从 `getevent -lp`、`wm size`、`wm density`、三条 `getprop` 解析出
    `DeviceProfile`（触摸节点、驱动名、四个轴、面板、SoC、机型），纯函数。**两个问题故意分开**：
    注入通道能不能带值（后端属性）vs 这台机面板能不能被标定（`ABS_MT_PRESSURE`/`ABS_MT_TOUCH_MAJOR` 各不同）。
  - `physical/kinematics.ts`：`机型 fit → 同 SoC 族 fit → 全局先验` 三层 fallback，并给出 `source` 与
    `fitted`（实际采纳了哪些字段）。
  - `capabilityOf()`：合成"能发什么 / 能标定什么"，给出 `pressureSource`（calibrated/prior）与
    `areaNote`（channel/panel/both）。
- **实测**：这台机的档案是 `pressure ✗ major ✓`，于是 `pressureSource = prior`、`areaNote = channel`。
  同一段代码换到有压力轴的面板会自动变成 `calibrated`。

### 3.8 标定：让"参考先验"变成"这台机已标定"

- **方案**：`POST /api/physical-phones/:serial/calibrate` → `spawn getevent -lt` 采 N 秒 → 杀进程收日志 →
  `parseGetevent` → `fitKinematics` → 写 `<data dir>/physical/profiles/kinematics.<model>.json`。
  面板上"压力/节奏的来源"那一行会随之从"参考先验"变成"已标定"。
- **两道防线**（都是真机踩出来的，见 §4）。
- **现状**：`fitted: reportHz`（119 Hz 实测），其余仍是先验——采集时只划没点，按压与点击间隔测不到。

---

## 4. 真机才暴露的坑（全部已修，记下来免得重犯）

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| 1 | `/api/physical-phones/.../stream` 一直 404 | HTTP 路由对 `/api/physical-phones` 前缀一律认领，末尾回 JSON 404，且它在 ROUTES 里排在镜像路由**之前** | 对 `/stream` 结尾的路径返回 `PASS` |
| 2 | 镜像路由报 "adb was not found" | handler 里读的是 `deps.adbPath?.()`（没传就是 undefined），文件里算好的 `adbPath()` 没用上 | 改用 `adbPath()` |
| 3 | 手势 200 但屏幕不动 | scrcpy 的 **session 包**（带尺寸）在编码器刚启动时就到了，此时写 control socket 被**静默丢弃** | 等**第一帧**：无头 viewer 数 hub 推给它的帧数，`frames > 0` 才发 |
| 4 | 手势路由 404 | 挂在 `/api/bots/**/android/**` 下，被 `routes/android.ts` 认领 | 换独立前缀 `/api/physical-gesture/:botId` |
| 5 | 标定产出 `maxVel = 2 697 248 px/s` | 两帧采样只隔微秒级；校验只看了"是不是正数" | 加合理区间（`maxVel` 200–20000 等），区间外保留先验并记 note |
| 6 | 面板说"已标定 fittsA, fittsB, …" 11 项 | fit 文件存的是**完整 kinetics + fitted 列表**，读取时把"文件里有的值"全当实测 | 只采纳 `fitted` 里列出的字段；旧文件无该列表时仍全采纳（向后兼容） |
| 7 | 打字一个个敲 | 中文要 ADBKeyBoard，没装就报错，助手退回逐字符 | `type_text` 先走 scrcpy 剪贴板粘贴 |

另外两个构建期的坑（见 §6.3）：argfile 里路径反斜杠被吃掉、`Set-Content -Encoding UTF8` 带 BOM。

---

## 5. UHID：为什么没做，要做怎么做

### 5.1 UHID 是什么

`/dev/uhid` 是 Linux 的用户态 HID 接口：程序可以往里写一份报告描述符 + 报告数据，内核会当作**一块真实的
HID 设备**注册进输入子系统。和 `injectInputEvent` 的区别是"事件从哪一层进系统"：

```
injectInputEvent：程序 → InputManagerService → App    （系统知道有人在代劳）
UHID：            程序 → 内核 → 输入子系统 → App        （系统以为有块真屏）
```

它解决的是"这块输入设备看起来像不像真的"（`name`/`vendor`/`bus` 三轴压力面积），
**不解决"设备数量多了一个"**——免 root 无论如何藏不掉多出来的那块。

### 5.2 这台设备上为什么不成立

| 步骤 | 结果 |
|---|---|
| `/dev/uhid` 存在，属组 `uhid`，`shell` 在组内（groups 有 `3011(uhid)`） | ✅ |
| `exec 3>/dev/uhid` | ✅ **OPEN OK**（SELinux 允许打开） |
| 经 scrcpy 发 `UHID_CREATE`（外层 type 12，`report_desc` 769 字节 digitizer 描述符） | server 无 protocol error，但 `getevent` 里**没有新设备** |
| 绕过 scrcpy，直接写内核 `UHID_CREATE2`（4376 字节 `uhid_event`，bus=0x18） | 写入不报错，`/dev/input` 仍只有原来 7 个设备 |
| `dmesg` | **读不到**（Android 上 shell 无权限），看不到内核原话 |

**结论**：文件能打开，设备建不出来。SELinux 在 `open` 上放行，但创建 HID 设备那部分操作没有规则
（或这台内核裁了 UHID 的一段）。要它成立只有 root 改策略，或换一台策略更宽的机器（无法预判哪台行）。

**判据**：`open` 成功但 `/dev/input` 数量不变 = 不可用。这个判据比看日志可靠，因为日志拿不到。

### 5.3 如果要做，步骤是什么

先说明：**scrcpy 的 server 原生支持 UHID**，不需要 fork、不需要自己实现 HID 协议。它的 `Controller`
里有三个分支：

```java
case ControlMessage.TYPE_UHID_CREATE:  getUhidManager().open(id, vendorId, productId, text, data);
case ControlMessage.TYPE_UHID_INPUT:   getUhidManager().writeInput(id, data);
case ControlMessage.TYPE_UHID_DESTROY: getUhidManager().close(id);
```

`report_desc` 是**任意字节**，所以客户端可以创建任意 HID 设备，包括 digitizer。

**客户端侧（已写好，`server/physical/inject/uhid.ts`）**：

- `descriptor(panelW, panelH)` → 10 指 digitizer 的 769 字节描述符，带 Tip Pressure / Width / Height 三轴
- `encodeReport(Map<finger, contact>)` → 每指 8 字节（status + X 小端 2 + Y 小端 2 + pressure + width + height）
- `UHID_MESSAGE = { create: 12, input: 13, destroy: 14 }`（**外层**控制消息类型；内核层是 `UHID_CREATE2=11` /
  `UHID_INPUT2=12`，两者不要混）

**外层消息格式**（照 `test_control_msg_serialize.c`）：

```
UHID_CREATE: type(1) id(2 BE) vendor(2 BE) product(2 BE) nameLen(1) name descLen(2 BE) desc
UHID_INPUT : type(1) id(2 BE) size(2 BE) report
UHID_DESTROY: type(1) id(2 BE)
```

**三个易错点**（写描述符时）：

1. X/Y 是 **16 bit 小端**；Logical Maximum 必须填**竖屏**面板尺寸，横屏点要变换 `(panel_w − y, x)`
2. 压力页 `0x30` 与 Generic Desktop 的 X **同名不同页**，必须先 `05 0D` 再发 Usage
3. 名字**不要照抄目标机型真名**——真机上不会出现两块同名全屏触摸屏，那比名字不像更容易被识别

**接入路径**（若某天换了支持的机器）：

1. 先用 §5.2 的判据确认可用（`open` 成功 **且** `/dev/input` 数量 +1）
2. 在 `capabilityOf()` 或 `Caps` 里加 `uhid: "unknown" | "available" | "unavailable"`，连接时探测一次
3. `physicalScreen.gesture()` 里按能力选后端：可用走 UHID，不可用走现在的 scrcpy 注入
4. **降级必须先写**：探测失败就静默回退，否则换机就崩

---

## 6. 自编 server 的构建（下次要改时照这个做）

### 6.1 一次性准备（约 2 GB，放非系统盘）

| 组件 | 来源 | 说明 |
|---|---|---|
| JDK 17 | `https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse` | 182 MB |
| cmdline-tools | `https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip` | 146 MB |
| platform | `sdkmanager "platforms;android-36"` | **必须 36**：源码用到 `VERSION_CODES.VANILLA_ICE_CREAM` |
| build-tools | `sdkmanager "build-tools;34.0.0"` | 提供 aidl / d8 |
| 源码 | `git clone --depth 1 --branch v5.0.1 https://github.com/Genymobile/scrcpy.git` | |

`ANDROID_HOME` 指到 sdk 目录，`JAVA_HOME` 指到 JDK 目录；接受 license：
`yes | sdkmanager --sdk_root=... --licenses`。

### 6.2 不用 gradle 的构建（PowerShell 复现 `server/build_without_gradle.sh`）

```powershell
# 1. 生成 BuildConfig（注意：必须无 BOM）
[IO.File]::WriteAllText("$gen\com\genymobile\scrcpy\BuildConfig.java", $bc, [Text.UTF8Encoding]::new($false))

# 2. aidl
& "$bt\aidl.exe" "-o$gen" -I. "android\content\IOnPrimaryClipChangedListener.aidl"
& "$bt\aidl.exe" "-o$gen" -I. -p "$platform\framework.aidl" "android\view\IDisplayWindowListener.aidl"

# 3. javac —— 源文件列表写进 @argfile，路径必须用正斜杠
& "$jdk\bin\javac.exe" -encoding UTF-8 -bootclasspath "$platform\android.jar" `
  -cp "$bt\core-lambda-stubs.jar;$gen" -d $classes -source 8 -target 8 "@$build\sources.txt"

# 4. dex
& "$jdk\bin\jar.exe" cf "$build\classes.jar" -C "$classes" .
& "$bt\d8.bat" --lib "$platform\android.jar" --min-api 21 --output "$build\dex" "$build\classes.jar"

# 5. 打包（只需要 classes.dex，app_process 靠 CLASSPATH 加载）
& "$jdk\bin\jar.exe" cfM "$build\scrcpy-server-omb-size.jar" -C "$build\dex" classes.dex
```

产物：classes.dex ≈ 213 KB → jar ≈ 96 KB（官方 jar 717 KB 是因为它是 APK，含 manifest/资源；
`app_process` 只需要 dex）。

### 6.3 构建期的三个坑

1. `@argfile` 里 Windows 反斜杠会被当成转义符 → **全部换成正斜杠**
2. `Set-Content -Encoding UTF8`（PowerShell 5.1）会加 **BOM**，javac 报"非法字符 \ufeff" → 用
   `[IO.File]::WriteAllText(..., [Text.UTF8Encoding]::new($false))`
3. `platforms;android-34` 编不过（缺 API 35/36 常量）→ 装 **android-36**

### 6.4 换 jar 后怎么确认生效

```powershell
adb shell "ls -la /data/local/tmp/openmausbot-scrcpy-*/"     # 会话期间才有 jar
# 或者看运行中进程的 CLASSPATH
adb shell "for p in \$(pgrep -f app_process); do tr '\0' '\n' < /proc/\$p/cmdline; done"
```

jar 在会话启动后会被清理，所以**要在会话进行中查**。

---

## 7. 通用性：换手机时会怎样

| 换到什么 | 现在这套 | 面积轴 | UHID | 你要做的 |
|---|---|---|---|---|
| 另一台小米/红米 | 全通 | ✓ | 大概率同样不可用 | 插上 + 标定 30 秒 |
| Pixel / 一加 | 全通 | ✓ | 可能可用（AOSP 较宽松） | 同上 |
| OPPO / vivo | 全通 | ✓ | 未知 → 探测后降级 | 同上 |
| 华为/荣耀新机 | ❌ | — | — | 不是 Android，别用 |
| Android 10 及以下 | 部分（无无线配对） | ✓ | — | 只能用 USB |

**唯一的换机成本是"插上 + 标定 30 秒"**，而且不标也能跑（参数用先验）。

支撑这件事的四个机制：`device-profile.ts`（探测）、`kinematics.ts`（分层）、`capabilityOf()`（能力视图）、
`thisLanesServer()` + `phone-proxy` 的回退（缺东西就降级）。

---

## 8. 操作手册

### 8.1 接一台真机

1. 手机开「开发者选项 → USB 调试」，插线，手机上点「允许 USB 调试」
2. **小米/红米必须再开「USB 调试（安全设置）」**（要登录小米账号）——不开的话
   `adb shell input tap` 会报 `SecurityException: Injecting input events requires INJECT_EVENTS`
3. 面板「手机」页签 → 底部「真机」→ 点「镜像」

### 8.2 标定（让参数变成这台机的）

点「标定」后在**手机屏幕上**：

> 划一下 → 停 1–2 秒 → 点 3–5 下 → 划一下 → 停 → 再点……

**只划不点，按压时长和点击间隔永远测不到**（实测两次都栽在这）。

### 8.3 让助手用这台真机

面板上点「给这个助手用」→ 一机一号。**绑定后要等该助手的下一次任务**才生效（环境变量在 MCP 进程启动时注入）。

**关键**：如果该助手的 MCP 进程是在加入编舞通道**之前**启动的，它里面没有 `PH_ANDROID_GESTURE_URL`，
会静默回退 `adb shell input`。**新建一个 bot** 是最可靠的验证方式（新 bot 必然启动新 MCP）。

### 8.4 自检命令

```sh
adb devices -l                                    # 设备在不在
adb shell getevent -lp | grep ABS_MT_             # 面板有哪些轴
adb shell input tap 500 1000                      # 权限（报 SecurityException 就是没开安全设置）
adb shell getevent -lt /dev/input/eventN          # 采标定数据
```

判断"助手是否真的走了编舞"：操作手机时 `adb shell ps -A | grep -c app_process` 应该 > 0
（编舞需要 scrcpy 会话）；如果是 0，说明走的是 `adb shell input` 回退。

---

## 9. 未完成项

| 项 | 状态 | 说明 |
|---|---|---|
| UHID | ❌ 这台机不成立 | 见 §5；换机可重试，判据在 §5.2 |
| 观测闭环 | ⏸ 未接 | `physical/probe.ts`（6 指标 + 2σ）与 `observe.ts`（判定 → suspend）已写好，缺面板入口；**需要人工基线 + 30 局数据才有意义** |
| 标定样本 | ⚠️ 薄 | 只测到 `reportHz` |
| `getTouchMajor` 实际值 | ⚠️ 未验 | 需要自检 App 读 `MotionEvent` |
| 视觉感知 L1–L4 | ⏸ 未接 | `physical/detect/*`（自写 PNG 解码 + NCC + 选层）已写好，缺调用方 |

---

## 10. 文件索引

```
shared/physical-phones.ts              wire 类型
server/physical-phones.ts              连接管理（注册表/adb/配对/绑定/能力探测/标定）
server/routes/physical-phones.ts       /api/physical-phones/*
server/routes/physical-screen.ts       镜像 WS + /api/physical-gesture/:botId
server/physical/device-profile.ts      能力探测（纯函数）
server/physical/kinematics.ts          机型 → 族 → 先验 三层
server/physical/calibrate.ts           getevent 解析 + 拟合
server/physical/calibrate-live.ts      面板标定（采集 + 落盘）
server/physical/inject/touch-message.ts  32 字节编码（含压力）
server/physical/inject/pressure.ts     压力包络
server/physical/inject/choreography.ts min-jerk / 贝塞尔 / OU / 过冲
server/physical/inject/clock.ts        ReportClock
server/physical/inject/sender.ts       实时流 + 离线播放
server/physical/inject/backend.ts      scrcpyTouchBackend（caps 诚实）
server/physical/inject/uhid.ts         UHID 描述符 + 80 字节报告（备用）
server/physical/scenario.ts            场景 + 分档 + 漂移 + 首屏校验
server/physical/runner.ts              执行计划
server/physical/probe.ts               6 指标 + 2σ
server/physical/observe.ts             判定 → suspend
server/physical/detect/*               PNG 解码 / NCC 模板 / 选层
server/physical/profiles.ts            应用档案
scripts/calibrate-touch.ts             离线标定 CLI
third_party/physical-phone/            自编 server jar（96 KB）
docs/verification/physical-phone.md    验收配方
```

**两个开关**（都是常量，不是用户设置）：

- `server/routes/physical-screen.ts` 的 `CHOREOGRAPHED_TOUCH = true` —— 人工镜像走编舞还是裸 scrcpy
- `thisLanesServer()` —— 用自编 jar 还是官方 jar（看文件在不在）

---

## 11. 让助手不去写 adb 脚本

真机接好之后，助手仍然可能绕开这条路。实测过一次：一个 bot 接了运营任务，嫌截图慢、费 token，自己在桌面 VM 里拷了一份 platform-tools，用 `host.docker.internal:5037` 连上宿主 adb，写了 `phone.sh` 和 `dy.py` 直接 `adb shell input` —— 正是本设计要消灭的最差路径。

它绕过的动机是效率：每个手势一次 round trip。所以靠两件事，不是靠叮嘱。

**一、给它批量入口**（`gesture_batch`，`POST /api/physical-gesture/:botId` 的 `batch` 类型）

- 一次 1–10 个 tap / swipe / text，逐个交给编舞层播放
- 批内间隔从既有 kinetics 的 gap 分布取（对数正态 + 15% 概率加犹豫长尾）。连发本身就是指纹，真人操作是断续的
- 拒绝嵌套 batch，单次上限 10 —— 否则一个 await 后面能挂无限工作
- 实测：真机 3 步 batch 返回 200，耗时 4.57 秒（手势本身约 0.4 秒，其余是两段间隔和会话启动）

**二、系统提示里写明红线**（`buildSystemPrompt` 的 `opts.phoneSerial`）

只有确实有手机的 bot 才拿到这段（722 字节），没有手机的连 section id 都不存在：

```
You have the real phone <serial>. Touch it only through the phone tools: tap, tap_text,
swipe, type_text, press, gesture_batch.
- Several actions in a row: one gesture_batch call. It draws a human pause between the steps.
- Never run `adb shell input` or write a script that does.
- Read the screen with read_screen. Use screenshot only when accessibility text is missing.
- Prefer tap_text over tap with coordinates.
```

配套的读屏瘦身：`read_screen` 只保留带文本/描述/id 的节点（250 行 → 120），`class` 去掉包名前缀。容器节点从来没人点，白占 token。

**注意：物理上堵不住。** adb 只监听 `127.0.0.1:5037`，但 Docker Desktop 会把宿主 loopback 透给容器，所以 VM 里的 `adb -H host.docker.internal:5037` 照样连得上；VM 有网，它也能自己下 platform-tools。可行的手段只有"消除动机 + 写明约束"。