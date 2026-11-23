# 安卓虚拟机（ReDroid 容器）：部署与配置

> 适用对象：需要"没有真机也能跑安卓"的客户。**这是可选功能**——只装真机的客户完全不需要本文任何一步。
> 记录时间：2026-11-22。技术结论均来自实机验证（Windows 11 + WSL 3.0.5 + Docker Desktop 4.9x）。

---

## 1. 先决定：这个客户到底要不要装

装的代价：一个独立 WSL 发行版、自己的 dockerd、2.37 GB 镜像、每台机器都要有虚拟化。
不装的代价：只能接真机。

**真机通道已经完整**（连接/配对/绑定/镜像/编舞/压力/节律/面积/文本粘贴），所以默认部署只要求真机。

只有在客户明确说"我没有手机，但我要跑安卓自动化"或"我要一台机器上并行跑很多个号"时，才装这个。

---

## 2. 为什么不能直接用 Docker Desktop

ReDroid 需要两样东西，Docker Desktop 的 Linux 虚拟机**两样都不给**：

1. **binder / binderfs 内核驱动** —— 安卓的 IPC 机制，宿主机内核必须编译了 `CONFIG_ANDROID_BINDER_IPC` 和 `binderfs`
2. **`--privileged` + 挂载 `/dev/binderfs`**

Docker Desktop 运行的是一个定制的 LinuxKit 虚拟机，内核里没有 binderfs，也无法把容器提到宿主内核层面。所以 ReDroid 容器在 Docker Desktop 里**要么起不来，要么起来了安卓也起不来**。

结论：**ReDroid 必须跑在一个"我们自己能控制内核"的 Linux 环境里**。在 Windows 上，这个环境就是 WSL2 里的一个独立发行版。

---

## 3. 架构

```
Windows 宿主机
├── Docker Desktop（可选，跑桌面子系统那类普通容器）
│     └── 与 ReDroid 完全隔离，互不影响
│
└── WSL2 发行版 "Ubuntu-Docker"      ← ReDroid 住在这里
      ├── 它自己的 dockerd           （不走 Docker Desktop 的引擎）
      ├── 镜像 redroid/redroid:14.0.0_64only-latest   （约 2.4 GB）
      └── 容器 omb-android-<digest>
            └── adb 端口发布到 127.0.0.1:<port>  →  Windows 的 adb 连它

面板侧：
  server/android-instances.ts  →  docker run 加 --publish
  device serial 是 127.0.0.1:<port>，不是容器 IP
```

**两个关键设计决定**（都是踩坑后定的，别改回去）：

1. **设备序列号用 `127.0.0.1:<port>`，不用容器 IP。** WSL2 每次启动会重新分配内部网段（实测从 `172.31.x` 变成 `172.22.x`），容器被 pin 在固定 IP 上，一旦网段变化 Windows 就没有路由，`adb connect` 超时 10060。端口发布走 WSL 的 localhost 转发，与网段无关。
2. **端口从容器地址派生**（`15555 + ((第三段 * 253 + 第四段) % 900)`），所以它和地址一样稳定，重启不变。

---

## 4. 安装（Windows 客户机）

### 4.1 前置检查

```powershell
# 虚拟化必须是开着的（BIOS 里也要开）
(Get-CimInstance Win32_ComputerSystem).HypervisorPresent     # 应为 True
wsl --version                                                # 有 WSL2 即可
```

没开虚拟化的机器装不了，直接告诉客户去 BIOS 开。

### 4.2 建发行版

```powershell
wsl --install -d Ubuntu-24.04 --name Ubuntu-Docker
```

第一次进入设置用户名时用 **root**（或记住用户名，后面命令加 `sudo`）。

### 4.3 在发行版里装 docker

```bash
# 以下在 WSL 里执行
apt-get update && apt-get install -y docker.io socat
systemctl enable --now docker
systemctl is-active docker          # 应为 active
```

`/etc/wsl.conf` 里必须有 systemd：

```ini
[boot]
systemd=true
```

（没有就加上，然后 `wsl --terminate Ubuntu-Docker` 重启发行版）

### 4.4 拉镜像

```bash
docker pull redroid/redroid:14.0.0_64only-latest
```

约 2.4 GB。国内网络需要代理，见 §5.2。

### 4.5 告诉 OpenMausBot 用这个发行版

默认就是 `Ubuntu-Docker`。如果客户用了别的名字：

```
配置项：android 发行版名（见 server/android-instances.ts 的 DEFAULT_ANDROID_DISTRO）
```

面板上打开「手机」→「模拟机」卡片 →「启动手机」，等 15 秒左右出现画面即为成功。

---

## 5. 四个配置要点（每一个都实际踩过）

### 5.1 别 pin 容器 IP，用端口发布

已在代码里（`server/android-instances.ts` 的 `portFor` 与 `--publish`）。如果有人把它改回固定 IP：

```
症状：容器 Up，但 adb devices 里没有它；
      adb connect 172.31.x.x:5555 → 超时（错误码 10060）
根因：WSL2 重启后内部网段变了（172.31.x → 172.22.x），Windows 没有到旧网段的路由
判据：Get-NetRoute | Where DestinationPrefix -like '172.31*'   ← 空
```

### 5.2 docker 的代理要配对端口

WSL 里的 dockerd 拉镜像走代理，配置在：

```
/etc/systemd/system/docker.service.d/http-proxy.conf
```

```ini
[Service]
Environment="HTTP_PROXY=http://<WSL宿主IP>:<端口>"
Environment="HTTPS_PROXY=http://<WSL宿主IP>:<端口>"
Environment="NO_PROXY=localhost,127.0.0.1,::1"
```

**两个坑**：

- **端口写错是最常见的**。实测一次配成 `172.22.16.1:16789`，`docker pull` 报
  `proxyconnect tcp: dial tcp 172.22.16.1:16789: connect: connection refused`，
  而同一 IP 的 `6789` 端口是通的。改完 `systemctl daemon-reload && systemctl restart docker`。
- **`<WSL宿主IP>` 会变**（WSL 重启后）。用 `ip route | grep default` 查当前值。稳定的写法是让脚本在
  每次启动时更新这个文件，或者干脆用 `127.0.0.1` + WSL 的 localhost 转发（如果代理监听在 Windows 的
  localhost）。

验证：

```bash
curl -s -o /dev/null -w '%{http_code}' -x http://<WSL宿主IP>:<端口> --max-time 6 https://registry-1.docker.io/v2/
# 返回 401 就是通的（Docker Hub 未认证的正常响应）
```

### 5.3 `.wslconfig` 的 kernel 配置可能根本没生效

历史上 ReDroid 需要自定义内核（binderfs）。项目文档里配了：

```ini
[wsl2]
kernel=E:\DockerData\wsl-kernel-redroid\bzImage
kernelModules=E:\\DockerData\\wsl-kernel-redroid\\modules.vhdx
loadKernelModules=ip_tables,iptable_nat,...,tun
```

**但实测发现：这些配置没生效**——两个发行版的 `uname -r` 都是标准微软内核
`6.18.54.1-microsoft-standard-WSL2`，而 ReDroid 容器照样跑起来了。

**含义**：新版 WSL 的标准内核**可能已经自带 binder**，不再需要分发自定义内核。

**要做的**：新机器先**不配** `kernel=`，直接试 `docker run redroid`。起得来就别配（省掉一整套内核构建与分发）；
起不来再回到自定义内核方案。这条能省掉客户部署里最麻烦的一环。

判据（起不来的样子）：容器 Up 几秒后 Exited，或 `docker logs` 里报 binder 相关的错。

### 5.4 别同时折腾 Docker Desktop

Docker Desktop 的 `vpnkit-bridge` 在 WSL NAT 模式下会因为系统代理而启动失败：

```
wsl: 检测到 localhost 代理配置，但未镜像到 WSL。NAT 模式下的 WSL 不支持 localhost 代理
vpnkit-bridge guest failed: exit status 1
→ Docker Desktop 引擎 500，docker ps 报 "Docker Desktop is unable to start"
```

修法：`%USERPROFILE%\.wslconfig` 的 `[wsl2]` 段加一行

```ini
autoProxy=false
```

然后 `wsl --shutdown` 让它生效。**这一行同时让 Docker Desktop 和 ReDroid 都受益。**

另外：Docker Desktop 4.99 在部分机器上会卡在 `Starting the Docker Engine...`，现象是
`apiproxy still dialing 192.168.65.7:2376: no route to host`、`vmmem`/`vmwp` 进程不存在。
这时候用命令行 docker 连 WSL 的引擎就行（见 §6），不必等它修。

---

## 6. 让 Windows 的 docker 命令连 WSL 的引擎（Docker Desktop 不可用时）

```bash
# WSL 里，做成开机自启
cat > /etc/systemd/system/docker-tcp-bridge.service <<'EOF'
[Unit]
Description=Docker socket TCP bridge for Windows clients
After=docker.service
Requires=docker.service

[Service]
ExecStart=/usr/bin/socat TCP-LISTEN:2375,fork,reuseaddr UNIX-CONNECT:/var/run/docker.sock
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now docker-tcp-bridge
```

```powershell
# Windows 侧：用户环境变量
[Environment]::SetEnvironmentVariable("DOCKER_HOST", "tcp://127.0.0.1:2375", "User")
```

验证 `docker ps` 能列出 `Ubuntu-Docker` 里的容器（包括 `omb-android-*`）。

注意：这样 Windows 的 docker 只管 WSL 里的容器，**Docker Desktop 自己的容器不在里面**。

---

## 7. 验证清单（装的到底成不成）

```powershell
# 1. 容器在跑
wsl -d Ubuntu-Docker -e docker ps --format "{{.Names}}|{{.Status}}|{{.Ports}}"
#    期望：omb-android-xxxx|Up ...|0.0.0.0:<port>->5555/tcp

# 2. 端口从 Windows 通
Test-NetConnection -ComputerName 127.0.0.1 -Port <port>

# 3. adb 认它
adb devices
#    期望：127.0.0.1:<port>   device

# 4. 安卓真的启动完成
adb -s 127.0.0.1:<port> shell getprop sys.boot_completed
#    期望：1

# 5. 面板能显示画面
#    手机页签 → 模拟机卡片 → 已就绪 → 点进去有画面
```

实测参考：容器 `Up` 到 `ready: true` 约 **9 秒**；`sys.boot_completed=1` 稍晚几秒。

---

## 8. 故障对照表

| 现象 | 根因 | 修法 |
|---|---|---|
| 面板一直"正在启动"，`adb devices` 里没有它 | WSL 网段变了，容器 IP 不可达 | 确认用的是端口发布（§5.1），`adb connect 127.0.0.1:<port>` |
| `docker pull` 报 `proxyconnect ... connection refused` | docker 的代理端口写错 | §5.2，改 `http-proxy.conf` |
| `docker pull` 报 `EOF` | 代理对某个 registry 不稳定 | 换代理；Docker Hub 通常通，`ghcr.io` 实测多次 EOF |
| 容器 Up 但安卓起不来 / 几秒后 Exited | 内核缺 binderfs | 先确认标准内核能不能跑（§5.3），不行才上自定义内核 |
| Docker Desktop 引擎 500 / `vpnkit-bridge exit status 1` | 系统代理 + WSL NAT | `.wslconfig` 加 `autoProxy=false` |
| Docker Desktop 卡 `Starting the Docker Engine` | 4.99 的 VM 网络没建（`vmmem` 不存在） | 用 §6 的命令行方案；或重启电脑再试 |
| 容器重建后 serial 变了 | 端口由容器地址派生，地址变了端口就变 | 正常现象；绑定关系按 bot 走，不受影响 |

---

## 9. 客户部署检查表

装之前逐条确认，任何一条不满足就别接这单：

- [ ] 虚拟化在 BIOS 里开着（`HypervisorPresent = True`）
- [ ] 公司策略允许装 WSL2 / Hyper-V（有些企业机禁掉）
- [ ] 磁盘剩余 ≥ 10 GB（镜像 2.4 GB + 容器数据）
- [ ] 内存 ≥ 16 GB（`.wslconfig` 默认给 WSL 10 GB，安卓容器要 3 GB 左右）
- [ ] 有可用代理，且能访问 `docker.io`（`ghcr.io` 可能是另一回事）
- [ ] 客户接受"这台机器上会有一个额外的 WSL 发行版"

不满足的话，给两条替代：接真机（USB），或者容器跑在你的服务器上、客户端只连过去。
