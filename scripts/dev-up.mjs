// 开发栈守护：后端 8799 与 Vite 5199 由它拉起，掉线就重启，直到有人主动停它。
//
// 为什么单独一个文件：宿主（DSH 等）的命令执行器把命令放进 job object，命令一结束就连 detached
// 子进程一起收掉——开发栈因此反复“自己关了”。这个守护进程由系统计划任务启动，不在那个 job 里，
// 才能活到人喊停。
import { spawn } from "node:child_process";
import { appendFileSync, openSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";

const cwd = process.argv[2] ? resolve(process.argv[2]) : process.cwd();
const BACKEND_PORT = 8799;
const WEB_PORT = 5199;
const RECHECK_MS = 10_000;
// 心跳写在自己单独的日志里：主日志被后端占着，守护进程哪天没了要能从时间戳反推。
const HEARTBEAT = join(cwd, ".tmp-dev-up.log");

const log = (line) => {
  const text = `[dev-up ${new Date().toISOString()}] ${line}\n`;
  console.log(text.trimEnd());
  try {
    appendFileSync(HEARTBEAT, text);
  } catch {
    // 心跳写不进去不影响守护本身。
  }
};

const listening = (port) =>
  new Promise((done) => {
    const socket = connect({ host: "127.0.0.1", port });
    const finish = (value) => {
      socket.destroy();
      done(value);
    };
    socket.setTimeout(1_000);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });

const parts = {
  backend: {
    port: BACKEND_PORT,
    args: ["--experimental-strip-types", "server/dev-server.ts"],
    out: join(cwd, ".tmp-server.log"),
    err: join(cwd, ".tmp-server.log.err"),
    env: { OMB_DEV_TRUST_LOCAL_BROWSER: "1" },
    child: null,
  },
  web: {
    port: WEB_PORT,
    args: ["node_modules/vite/bin/vite.js"],
    out: join(cwd, ".tmp-vite.log"),
    err: join(cwd, ".tmp-vite.log.err"),
    env: {},
    child: null,
  },
};

function start(part, name) {
  const out = openSync(part.out, "a");
  const err = openSync(part.err, "a");
  const child = spawn(process.execPath, part.args, {
    cwd,
    stdio: ["ignore", out, err],
    env: { ...process.env, ...part.env },
    windowsHide: true,
  });
  child.on("exit", (code, signal) => {
    log(`${name} exited (code ${code ?? "null"}${signal ? `, ${signal}` : ""})`);
    if (part.child === child) part.child = null;
  });
  part.child = child;
  log(`${name} started as ${child.pid}`);
}

async function sync() {
  for (const [name, part] of Object.entries(parts)) {
    if (part.child && part.child.exitCode === null) continue;
    if (await listening(part.port)) {
      if (part.child) part.child = null;
      continue;
    }
    start(part, name);
  }
}

function stopAll() {
  for (const [name, part] of Object.entries(parts)) {
    if (!part.child) continue;
    log(`stopping ${name} ${part.child.pid}`);
    part.child.kill();
    part.child = null;
  }
}

log(`watching ${cwd}: backend ${BACKEND_PORT}, web ${WEB_PORT}`);
await sync();
let beats = 0;
const ticker = setInterval(() => {
  beats += 1;
  log(`alive ${beats} | ${Object.entries(parts).map(([name, part]) => `${name}=${part.child?.pid ?? "-"}`).join(" ")}`);
  void sync().catch((error) => log(`sync failed: ${error.message}`));
}, RECHECK_MS);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    clearInterval(ticker);
    stopAll();
    process.exit(0);
  });
}
// 进程被外部强杀时不走信号：把退出原因留在心跳里，下次能看出是「被杀」还是「自然结束」。
process.on("exit", (code) => {
  try {
    appendFileSync(HEARTBEAT, `[dev-up ${new Date().toISOString()}] exit code ${code}\n`);
  } catch {
    // 已经到了退出阶段，写不进去就算了。
  }
});
