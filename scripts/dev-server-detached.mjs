// 以脱离父进程的方式启动开发后端，父 shell 关闭也不会带走它。
import { spawn } from "node:child_process";
import { openSync } from "node:fs";

const cwd = process.argv[2] ?? process.cwd();
const out = openSync(`${cwd}\\.tmp-server.log`, "a");
const err = openSync(`${cwd}\\.tmp-server.log.err`, "a");

const child = spawn(process.execPath, ["--experimental-strip-types", "server/dev-server.ts"], {
  cwd,
  detached: true,
  stdio: ["ignore", out, err],
  env: { ...process.env, OMB_DEV_TRUST_LOCAL_BROWSER: "1" },
  windowsHide: true,
});
child.unref();
console.log(JSON.stringify({ started: child.pid, cwd }));
