import { useEffect, useRef, useState } from "react";
import { Box, Loader2, Power, Smartphone } from "lucide-react";
import { usePageVisible } from "@/lib/page-visible";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { cn } from "@/lib/cn";
import { ANDROID_KEY_NAMES, AndroidNavButtons, fittedUnitPoint, type UnitPoint } from "./android-device-parts";
import { PhoneScreenPanel } from "./PhoneScreenPanel";
import { PhysicalPhoneSection, label, usePhysicalPhones } from "./PhysicalPhoneSection";
import type { AndroidDeviceInput, AndroidDeviceStatus, AndroidUsbDevice } from "@/types/ogb";

const EMPTY_STATUS: AndroidDeviceStatus = { available: false, devices: [] };
const PHONES = "/api/physical-phones";

export type AndroidUsbDevicesStatus = AndroidDeviceStatus & {
  /** A check has finished, successfully or not; read `reasonCode` before trusting an empty list. */
  scanned: boolean;
};

/** How the panel reaches adb. The desktop shell answers over its preload bridge; a browser has none, so it talks to
 * the server's /api/android routes instead. Both expose the same three calls; only a browser can start a phone on
 * this computer, because only there is the phone a container the server runs. */
type AndroidChannel = {
  status(): Promise<AndroidDeviceStatus>;
  frame(serial: string): Promise<string>;
  input(serial: string, payload: AndroidDeviceInput): Promise<void>;
  start(): Promise<void>;
  /** Stops the container. Its disk is kept, so the next start is the same phone. */
  stop(): Promise<void>;
  /** Deletes the container: the phone's apps and sign-ins go with it. */
  remove(): Promise<void>;
};

async function httpJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, { ...init, headers: { ...init?.headers, ...(init?.body ? { "content-type": "application/json" } : {}) } });
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(body?.error || `Request failed (${response.status})`);
  return body;
}

/** Cached so the reference is stable: the panel and its hook both read it, and a fresh object per render
 * would restart their effects on every commit. Keyed by the bridge itself and the bot, so a bridge that
 * appears or is replaced — the desktop shell attaching, or a test swapping it — takes effect on the next
 * read, and two bots in one page never share a channel (each drives its own container). */
const UNSET = Symbol("android-channel-unset");
let cachedBridge: unknown = UNSET;
let cachedBotId: string | undefined;
let cachedChannel: AndroidChannel | null = null;

export function resetAndroidChannelForTests(): void {
  cachedBridge = UNSET;
  cachedBotId = undefined;
  cachedChannel = null;
}

/** `botId` addresses one bot's own phone. Without it a browser falls back to whatever adb already holds. */
export function androidChannel(botId?: string): AndroidChannel | null {
  const bridge = window.ogb?.androidDevice ?? null;
  if (cachedBridge !== UNSET && cachedBridge === bridge && cachedBotId === botId) return cachedChannel;
  cachedBridge = bridge;
  cachedBotId = botId;
  if (bridge) {
    cachedChannel = {
      status: () => bridge.status(),
      frame: async (serial) => (await bridge.frame(serial)).dataUrl,
      input: (serial, payload) => bridge.input(serial, payload),
      // The desktop shell reaches the phone directly: there is no container for it to start or delete.
      start: async () => {
        throw new Error("Only a browser on this computer can start a phone");
      },
      remove: async () => {
        throw new Error("Only a browser on this computer can delete a phone");
      },
      stop: async () => {
        throw new Error("Only a browser on this computer can stop a phone");
      },
    };
    return cachedChannel;
  }
  const base = botId ? `/api/bots/${encodeURIComponent(botId)}/android` : "/api/android";
  cachedChannel = {
    status: async () => (await httpJson(`${base}/status`)) as AndroidDeviceStatus,
    start: async () => {
      await httpJson(`${base}/start`, { method: "POST" });
    },
    remove: async () => {
      await httpJson(`${base}/remove`, { method: "POST" });
    },
    stop: async () => {
      await httpJson(`${base}/stop`, { method: "POST" });
    },
    frame: async (serial) => {
      const response = await fetch(`${base}/frame/${encodeURIComponent(serial)}`, { cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || "Could not read the Android screen");
      }
      const blob = await response.blob();
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read the Android screen"));
        reader.readAsDataURL(blob);
      });
    },
    input: async (serial, payload) => {
      await httpJson(`${base}/input/${encodeURIComponent(serial)}`, { method: "POST", body: JSON.stringify(payload) });
    },
  };
  return cachedChannel;
}

async function readServerPhones(): Promise<AndroidDeviceStatus> {
  try {
    const answer = await api<AndroidDeviceStatus>("/api/usb-phones", { background: true });
    return Array.isArray(answer.devices) ? answer : EMPTY_STATUS;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return EMPTY_STATUS;
    throw cause;
  }
}

/** `botId` reads that bot's own phone (胡扯AI 定制：每个 bot 一台 ReDroid); `serverPhones` lists the phones plugged
 *  into the server's own computer for a client that has no adb of its own. */
export function useAndroidUsbDevices(options: { botId?: string; serverPhones?: boolean } = {}): AndroidUsbDevicesStatus {
  const channel = androidChannel(options.botId);
  const serverPhones = options.serverPhones === true;
  const read = serverPhones ? readServerPhones : channel?.status;
  const [status, setStatus] = useState<AndroidDeviceStatus>(EMPTY_STATUS);
  const [scanned, setScanned] = useState(false);
  const pageVisible = usePageVisible();

  useEffect(() => {
    if (!read) {
      setStatus(EMPTY_STATUS);
      setScanned(true);
      return;
    }
    // Every tick is an adb subprocess, so nothing runs while hidden.
    if (!pageVisible) return;
    let alive = true;
    // Overlapping adb checks can answer out of order; an older answer is dropped.
    let issued = 0;
    let answered = 0;
    const refresh = async () => {
      const check = ++issued;
      const superseded = () => check < answered;
      try {
        const next = await read();
        if (alive && !superseded()) {
          answered = check;
          setStatus(next);
        }
      } catch (cause) {
        if (alive && !superseded()) {
          answered = check;
          setStatus({
            available: false,
            devices: [],
            reasonCode: "adb-failed",
            message: cause instanceof Error ? cause.message : String(cause),
          });
        }
      } finally {
        if (alive && !superseded()) setScanned(true);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [channel, pageVisible, serverPhones]);

  return { ...status, scanned };
}

function deviceLabel(device: AndroidUsbDevice) {
  return device.model === "Android device" ? device.serial : device.model;
}


export function AndroidDevicePanel({ status, botId, serverPhones = false }: { status: AndroidDeviceStatus; botId?: string; serverPhones?: boolean }) {
  const physical = usePhysicalPhones();
  const channel = androidChannel(botId);
  const pageVisible = usePageVisible();
  const authorized = status.devices.filter((device) => device.state === "device");
  const [serial, setSerial] = useState(authorized[0]?.serial ?? status.devices[0]?.serial ?? "");
  const [frame, setFrame] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const pointerRef = useRef<{ point: UnitPoint; at: number } | null>(null);
  const wheelRef = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | null }>({
    x: 0,
    y: 0,
    timer: null,
  });
  const selected = status.devices.find((device) => device.serial === serial) ?? status.devices[0];
  /** Which phone the screen shows: the bot's own container (null) or a real phone on a cable. */
  const [chosen, setChosen] = useState<string | null>(null);
  const selectedSerial = selected?.serial;
  const selectedState = selected?.state;
  /** This phone is a container on this computer, not a handset on a cable: it is offline until someone starts it,
   * and no amount of re-plugging or USB debugging changes that. */
  const ownPhone = status.container !== undefined;
  /** A handset on a cable, seen from a client with no adb of its own: the server streams it with scrcpy, which is
   *  smoother than the still frames a bot's own container is read with. */
  const scrcpyViewer = serverPhones && !ownPhone;

  useEffect(() => {
    if (!selected && status.devices[0]) setSerial(status.devices[0].serial);
    if (selected && !status.devices.some((device) => device.serial === selected.serial)) {
      setSerial(status.devices[0]?.serial ?? "");
    }
  }, [selected, status.devices]);

  // The poll picks the phone up on its own; this only stops the button spinning once it has answered.
  useEffect(() => {
    if (selectedState === "device") setStarting(false);
  }, [selectedState]);

  useEffect(() => {
    if (!channel || scrcpyViewer || !selectedSerial || selectedState !== "device" || !pageVisible) {
      if (!pageVisible) return;
      setFrame(null);
      return;
    }
    let alive = true;
    let timer: number | null = null;
    const capture = async () => {
      try {
        const dataUrl = await channel.frame(selectedSerial);
        if (alive) {
          setFrame(dataUrl);
          setError(null);
        }
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (alive) timer = window.setTimeout(() => void capture(), 850);
      }
    };
    void capture();
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [channel, selectedSerial, selectedState, pageVisible, scrcpyViewer]);

  useEffect(
    () => () => {
      if (wheelRef.current.timer) clearTimeout(wheelRef.current.timer);
    },
    [],
  );

  const send = (payload: AndroidDeviceInput) => {
    if (!channel || !selected || selected.state !== "device") return;
    void channel.input(selected.serial, payload).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const startPhone = () => {
    if (!channel) return;
    setStarting(true);
    setError(null);
    void channel.start().catch((cause) => {
      setStarting(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  /** Stops the container and keeps its disk: the next start is the same phone, apps and all. */
  const stopPhone = () => {
    if (!channel) return;
    setStarting(true);
    setError(null);
    void channel.stop()
      // The status hook re-reads every two seconds, so the panel settles on its own: a full reload would throw away
      // scroll position and every other panel's state for no gain.
      .then(() => {
        setStarting(false);
        setFrame(null);
      })
      .catch((cause) => {
        setStarting(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  };
  const unitPoint = (
    event: React.PointerEvent<HTMLDivElement>,
    clampToPhone = false,
  ): UnitPoint | null =>
    imageRef.current ? fittedUnitPoint(event.currentTarget.getBoundingClientRect(), dimensions, event, clampToPhone) : null;

  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const named = ANDROID_KEY_NAMES[event.key];
    if (named) {
      event.preventDefault();
      send({ type: "key", key: named });
    } else if (/^[A-Za-z0-9 _.,@-]$/.test(event.key)) {
      event.preventDefault();
      send({ type: "text", text: event.key });
    }
  };

  const wheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!dimensions.width || !dimensions.height) return;
    event.preventDefault();
    const gesture = wheelRef.current;
    gesture.x += event.deltaX;
    gesture.y += event.deltaY;
    if (gesture.timer) clearTimeout(gesture.timer);
    gesture.timer = setTimeout(() => {
      const horizontal = Math.abs(gesture.x) > Math.abs(gesture.y);
      const delta = horizontal ? gesture.x : gesture.y;
      gesture.x = 0;
      gesture.y = 0;
      gesture.timer = null;
      if (Math.abs(delta) < 2) return;
      const distance = Math.max(0.18, Math.min(0.45, Math.abs(delta) / 500));
      const direction = delta > 0 ? -1 : 1;
      const from = horizontal ? { x: 0.5, y: 0.5 } : { x: 0.5, y: 0.65 };
      const to = horizontal
        ? { x: from.x + direction * distance, y: from.y }
        : { x: from.x, y: from.y + direction * distance };
      send({
        type: "swipe",
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
        durationMs: 260,
        width: dimensions.width,
        height: dimensions.height,
      });
    }, 80);
  };

  const ready = Boolean(selected && selected.state === "device");
  const realPhones = physical.phones;
  const real = realPhones.find((phone) => phone.serial === chosen) ?? null;

  // The same three keys reach whichever phone is on screen: a container answers over its own channel, a real phone over
  // `input keyevent`, because a key has no path to shape.
  const press = (key: "back" | "home" | "recent") => {
    if (!real) {
      send({ type: "key", key });
      return;
    }
    void api(`${PHONES}/${encodeURIComponent(real.serial)}/key`, { method: "POST", body: JSON.stringify({ name: key }) })
      .catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem)));
  };

  return (
    <div className="space-y-3 pb-5">
      <div className="mb-1.5 mt-2 flex items-center justify-between gap-2 text-[13px]">
        <span className="flex min-w-0 items-center gap-2 font-medium text-ink">
          {real ? <Smartphone size={15} className="text-success" /> : <Box size={15} className="text-accent" />}
          <span className="truncate">{real ? label(real) : selected ? deviceLabel(selected) : t("computer.android.ownPhoneTitle")}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-ink-secondary">
          <span className={`size-1.5 rounded-full ${(real ? real.state === "device" : ready) ? "bg-success" : "bg-ink-secondary/40"}`} />
          {real
            ? [real.state === "device" ? t("computer.android.physical.ready") : real.state, real.android ? `Android ${real.android}` : ""].filter(Boolean).join(" · ")
            : ownPhone ? t("computer.android.onThisComputer") : t("computer.android.usb")}
        </span>
        {ownPhone && ready && !real && (
          <button
            type="button"
            onClick={stopPhone}
            disabled={starting}
            className="shrink-0 rounded-lg bg-control px-2.5 py-1 text-[11px] text-ink-secondary hover:text-ink disabled:opacity-50"
          >
            {t("computer.android.stopPhone")}
          </button>
        )}
      </div>

      {real ? (
        real.state === "device" ? (
          <>
            <PhoneScreenPanel key={real.serial} serial={real.serial} name={label(real)} basePath={PHONES} />
            <div className="grid grid-cols-3 gap-2">
              <AndroidNavButtons onKey={press} />
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-warning/25 bg-warning/10 p-4 text-[12px] leading-relaxed text-warning">
            {real.state === "unauthorized" ? t("computer.android.unauthorized") : t("computer.android.badState", { state: real.state })}
          </div>
        )
      ) : !ready ? (
        <div className="rounded-xl border border-warning/25 bg-warning/10 p-4 text-[12px] leading-relaxed text-warning">
          {selected.state === "unauthorized" ? (
            t("computer.android.unauthorized")
          ) : ownPhone && !status.running ? (
            <div className="space-y-3">
              <div>
                <div className="font-medium text-ink">{t("computer.android.phoneStopped")}</div>
                <div className="mt-1 text-ink-secondary">{t("computer.android.phoneStoppedDetail")}</div>
              </div>
              <button
                type="button"
                onClick={startPhone}
                disabled={starting}
                aria-busy={starting}
                className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:brightness-110 disabled:opacity-50"
              >
                {starting ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />}
                {t(starting ? "computer.android.startingPhone" : "computer.android.startPhone")}
              </button>
              {starting && <div className="text-ink-secondary">{t("computer.android.startPhoneWait")}</div>}
            </div>
          ) : ownPhone && selected.state === "offline" ? (
            // `offline` means both "still booting" and "cannot be reached", and adb does not tell them apart. Say the
            // likely thing first and keep the check that fixes the other case underneath.
            <div className="space-y-1.5">
              <div>{t("computer.android.phoneBooting")}</div>
              <div className="text-[11px]">{t("computer.android.offlineHint")}</div>
            </div>
          ) : (
            t(ownPhone ? "computer.android.phoneBooting" : "computer.android.badState", { state: selected.state })
          )}
        </div>
      ) : scrcpyViewer ? (
        <PhoneScreenPanel key={selected.serial} serial={selected.serial} name={deviceLabel(selected)} />
      ) : (
        <>
          <div
            role="application"
            aria-label={t("computer.android.screenAria", { name: deviceLabel(selected) })}
            tabIndex={0}
            onKeyDown={keyDown}
            onWheel={wheel}
            onPointerDown={(event) => {
              const point = unitPoint(event);
              if (!point) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              pointerRef.current = { point, at: performance.now() };
            }}
            onPointerUp={(event) => {
              const start = pointerRef.current;
              const end = unitPoint(event, true);
              pointerRef.current = null;
              if (!start || !end) return;
              const distance = Math.hypot(end.x - start.point.x, end.y - start.point.y);
              if (distance < 0.012) {
                send({ type: "tap", ...end, ...dimensions });
              } else {
                send({
                  type: "swipe",
                  fromX: start.point.x,
                  fromY: start.point.y,
                  toX: end.x,
                  toY: end.y,
                  durationMs: performance.now() - start.at,
                  ...dimensions,
                });
              }
              event.currentTarget.focus();
            }}
            onPointerCancel={() => {
              pointerRef.current = null;
            }}
            className="mx-auto flex h-[520px] w-full touch-none cursor-pointer items-center justify-center overflow-hidden overscroll-none rounded-[28px] bg-black outline-none ring-1 ring-white/10 focus:ring-2 focus:ring-accent"
          >
            {frame ? (
              <img
                ref={imageRef}
                src={frame}
                alt={t("computer.android.screenAlt", { name: deviceLabel(selected) })}
                draggable={false}
                onLoad={(event) => {
                  setDimensions({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  });
                }}
                className="pointer-events-none h-full w-full select-none object-contain"
              />
            ) : (
              <Loader2 size={20} className="animate-spin text-ink-secondary" />
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            <AndroidNavButtons onKey={press} />
          </div>
          <div className="text-center text-[11px] leading-relaxed text-ink-secondary">
            {t("computer.android.hint")}
          </div>
        </>
      )}

      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger">
          {error}
        </div>
      )}

      {/* Which phone the screen shows. Cards, not a dropdown: the list grows as phones are plugged in, and a card can
          carry the state the screen is showing. */}
      <div className="pt-1 text-[13px] text-ink-secondary">{t("computer.android.phones")}</div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setChosen(null)}
          className={cn(
            "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
            real ? "border-transparent bg-card hover:bg-raised-hover" : "border-accent/60 bg-card",
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-ink">
            <Box size={13} className="text-accent" />
            <span className="truncate">{ownPhone ? "ReDroid" : selected ? deviceLabel(selected) : t("computer.android.ownPhoneTitle")}</span>
          </span>
          <span className="text-[11px] text-ink-secondary">
            {ready ? t("computer.android.physical.ready") : selected?.state ?? t("computer.android.phoneStopped")}
          </span>
        </button>
        {realPhones.map((phone) => (
          <button
            key={phone.serial}
            type="button"
            onClick={() => setChosen(phone.serial)}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
              real?.serial === phone.serial ? "border-accent/60 bg-card" : "border-transparent bg-card hover:bg-raised-hover",
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-ink">
              <Smartphone size={13} className={phone.state === "device" ? "text-success" : "text-ink-secondary"} />
              <span className="truncate">{label(phone)}</span>
            </span>
            <span className="text-[11px] text-ink-secondary">
              {[phone.state === "device" ? t("computer.android.physical.ready") : phone.state, phone.android ? `Android ${phone.android}` : ""].filter(Boolean).join(" · ")}
            </span>
            {phone.boundBotId === botId && <span className="text-[10px] text-success">{t("computer.android.physical.boundHere")}</span>}
          </button>
        ))}
      </div>

      {!ownPhone && (
        <details className="rounded-xl bg-card px-4 py-2.5">
          <summary className="cursor-pointer text-[11px] text-ink-secondary">{t("computer.android.setupTitle")}</summary>
          <div className="mt-2">
            <ol className="list-decimal space-y-1.5 pl-4 text-[12px] leading-relaxed text-ink-secondary">
              <li>{t("computer.android.step1")}</li>
              <li>
                {t("computer.android.step2").split(/(\{buildNumber\}|\{usbDebugging\})/).map((part, index) =>
                  part === "{buildNumber}" || part === "{usbDebugging}"
                    ? <span key={index} className="text-ink">{t(part === "{buildNumber}" ? "computer.android.buildNumber" : "computer.android.usbDebugging")}</span>
                    : part,
                )}
              </li>
              <li>
                {t("computer.android.step3a")}{" "}
                <span className="text-ink">{t("computer.android.allowUsbDebugging")}</span>{" "}
                {t("computer.android.step3b")}
              </li>
            </ol>
            <div className="mt-2 text-[11px] leading-relaxed text-ink-secondary">{t("computer.android.agentNote")}</div>
          </div>
        </details>
      )}

      <details className="rounded-xl bg-card px-4 py-2.5">
        <summary className="cursor-pointer text-[11px] text-ink-secondary">{t("computer.android.physical.manage")}</summary>
        <div className="mt-2">
          <PhysicalPhoneSection botId={botId} status={physical} onChanged={physical.refresh} />
        </div>
      </details>
    </div>
  );
}
