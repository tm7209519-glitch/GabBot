// What this phone is, for the purpose of picking a coordinate bucket.
//
// A control sits where the app version, the model, the panel, the density and the language put it. Reading all five is
// five short adb calls, so callers keep the answer for the life of one run rather than per step.
export type Adb = (args: string[], options?: { timeoutMs?: number }) => Promise<Buffer>;

export type PhoneIdentity = {
  app: string;
  appVersion?: string;
  model?: string;
  size?: [number, number];
  dpi?: number;
  locale?: string;
};

export async function phoneIdentity(adb: Adb, serial: string, app: string): Promise<PhoneIdentity> {
  const [version, model, size, dpi, locale] = await Promise.all([
    adb(["-s", serial, "shell", "dumpsys", "package", app], { timeoutMs: 8_000 })
      .then((out) => /versionName=(\S+)/.exec(out.toString("utf8"))?.[1])
      .catch(() => undefined),
    adb(["-s", serial, "shell", "getprop", "ro.product.model"], { timeoutMs: 4_000 })
      .then((out) => out.toString("utf8").trim() || undefined)
      .catch(() => undefined),
    adb(["-s", serial, "shell", "wm", "size"], { timeoutMs: 4_000 })
      .then((out) => /(\d+)x(\d+)/.exec(out.toString("utf8")))
      .then((match) => (match ? ([Number(match[1]), Number(match[2])] as [number, number]) : undefined))
      .catch(() => undefined),
    adb(["-s", serial, "shell", "wm", "density"], { timeoutMs: 4_000 })
      .then((out) => Number(/(\d+)/.exec(out.toString("utf8"))?.[1] ?? 0) || undefined)
      .catch(() => undefined),
    adb(["-s", serial, "shell", "getprop", "persist.sys.locale"], { timeoutMs: 4_000 })
      .then((out) => out.toString("utf8").trim() || undefined)
      .catch(() => undefined),
  ]);
  return {
    app,
    ...(version ? { appVersion: version } : {}),
    ...(model ? { model } : {}),
    ...(size ? { size } : {}),
    ...(dpi ? { dpi } : {}),
    ...(locale ? { locale } : {}),
  };
}
