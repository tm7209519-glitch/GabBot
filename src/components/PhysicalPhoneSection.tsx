import { useEffect, useState } from "react";
import { Link2, Link2Off, Loader2, Pencil, RotateCw, ShieldAlert, Smartphone, Undo2, Usb, Wifi } from "lucide-react";
import { usePageVisible } from "@/lib/page-visible";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { PhoneScreenPanel } from "./PhoneScreenPanel";
import type { PhysicalPhone, PhysicalPhonesAnswer } from "@/types/ogb";

const EMPTY: PhysicalPhonesAnswer = { available: false, phones: [] };
const BASE = "/api/physical-phones";

export type PhysicalPhonesStatus = PhysicalPhonesAnswer & {
  /** A read finished, so an empty list means "none" rather than "not yet asked". */
  scanned: boolean;
  /** Asks again now, after a pairing or a binding changed what this computer has. */
  refresh: () => void;
};

/** The real phones this computer can drive.
 *
 * One poll for the whole page, shared by every caller that needs the list (the phone section, the bot's panel tab
 * decision): each tick is an adb call, and a second poll would double it for no new answer. Polled only while
 * something on screen is watching it.
 */
const listeners = new Set<() => void>();
let snapshot: PhysicalPhonesAnswer = EMPTY;
let scannedOnce = false;
let poller: number | null = null;
let watchers = 0;
let issued = 0;
let answered = 0;

const announce = () => { for (const listener of listeners) listener(); };

async function readPhones(): Promise<void> {
  const check = ++issued;
  try {
    const next = await api<PhysicalPhonesAnswer>(BASE, { background: true });
    if (check >= answered) {
      answered = check;
      snapshot = Array.isArray(next.phones) ? next : EMPTY;
    }
  } catch (cause) {
    if (check >= answered) {
      answered = check;
      snapshot = { available: false, reasonCode: "adb-failed", message: cause instanceof Error ? cause.message : String(cause), phones: [] };
    }
  } finally {
    scannedOnce = true;
    announce();
  }
}

function startPolling(): void {
  if (poller !== null) return;
  void readPhones();
  poller = window.setInterval(() => void readPhones(), 2_000);
}

function stopPolling(): void {
  if (poller === null) return;
  window.clearInterval(poller);
  poller = null;
}

export function usePhysicalPhones(): PhysicalPhonesStatus {
  const pageVisible = usePageVisible();
  const [, bump] = useState(0);

  useEffect(() => {
    const listener = () => bump((count) => count + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  useEffect(() => {
    if (!pageVisible) return;
    watchers += 1;
    startPolling();
    return () => {
      watchers -= 1;
      if (watchers === 0) stopPolling();
    };
  }, [pageVisible]);

  return { ...snapshot, scanned: scannedOnce, refresh: () => void readPhones() };
}

/** The phones one bot may drive: the ones the person assigned it. Empty when it has none. */
export function phonesOfBot(status: PhysicalPhonesAnswer, botId: string): PhysicalPhone[] {
  return status.phones.filter((phone) => (phone.boundBotIds ?? []).includes(botId));
}

/** Whether one bot has a phone the panel may show, asked once per bot: the phone tab is that bot's own.
 *
 * `known` says the answer arrived, so "no phone" is a fact rather than a request still in flight — the tab must not
 * flicker away while the server is being asked.
 */
export function useBotPhone(botId: string): { serial: string | null; known: boolean } {
  const [state, setState] = useState<{ serial: string | null; known: boolean }>({ serial: null, known: false });
  useEffect(() => {
    let alive = true;
    setState({ serial: null, known: false });
    void api<{ serial?: string | null }>(`/api/bots/${encodeURIComponent(botId)}/physical-phone`, { background: true })
      .then((answer) => { if (alive) setState({ serial: answer?.serial ?? null, known: true }); })
      // A failed ask is not "no phone": leaving it unknown keeps the tab as it was rather than flickering it away.
      .catch(() => { if (alive) setState({ serial: null, known: false }); });
    return () => { alive = false; };
  }, [botId]);
  return state;
}

export const label = (phone: PhysicalPhone) => phone.label ?? phone.model ?? phone.serial;

export function stateText(phone: PhysicalPhone): string {
  if (phone.state === "device") return t("computer.android.physical.ready");
  if (phone.state === "unauthorized") return t("computer.android.unauthorized");
  if (phone.state === "offline") return t("computer.android.physical.offline");
  return t("computer.android.physical.unknown", { state: phone.state });
}

/** A channel younger than the cooldown is not ready for a valuable account: the reference design says a week. */
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1_000;

function isNew(phone: PhysicalPhone): boolean {
  if (!phone.firstUsedAt) return false;
  const at = Date.parse(phone.firstUsedAt);
  return Number.isFinite(at) && Date.now() - at < COOLDOWN_MS;
}

/** The real phone beside a bot's own phone: plugged in, paired over the network, or remembered from before. */
export function PhysicalPhoneSection({
  botId,
  status,
  onChanged,
}: {
  botId?: string;
  status: PhysicalPhonesStatus;
  onChanged?: () => void;
}) {
  const [serial, setSerial] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  /** What the phone answered about itself, once mirroring started: where its touch numbers come from. */
  const [numbers, setNumbers] = useState<{ pressureSource: "calibrated" | "prior"; rhythm: "model" | "soc" | "default" } | null>(null);
  /** What the last calibration measured, kept under the screen so it is read where it happened. */
  const [note, setNote] = useState<string | null>(null);
  const [form, setForm] = useState({ host: "", port: "", pairPort: "", code: "" });

  const phones = status.phones;
  const selected = phones.find((phone) => phone.serial === serial) ?? null;
  useEffect(() => {
    if (serial && !phones.some((phone) => phone.serial === serial)) setSerial(null);
  }, [phones, serial]);

  const run = async (key: string, task: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const mirror = (phone: PhysicalPhone) => run(`mirror:${phone.serial}`, async () => {
    // A cable phone is adopted first so the stream route knows it; a remembered wireless one is connected again.
    await api(`${BASE}/connect`, {
      method: "POST",
      body: JSON.stringify(phone.link === "wifi" ? { address: phone.address ?? phone.serial } : { serial: phone.serial }),
    });
    // Ask what this phone can do, so the panel can say whether the envelope is measured or a prior. A profile that did
    // not answer (or answered in a shape this build does not know) must not stop the mirror from opening.
    const asked = await api<{ capability?: { pressureSource: "calibrated" | "prior" }; kinematics?: { source: "model" | "soc" | "default" } }>(
      `${BASE}/${encodeURIComponent(phone.serial)}/profile`,
    ).catch(() => null);
    setNumbers(asked?.capability && asked.kinematics
      ? { pressureSource: asked.capability.pressureSource, rhythm: asked.kinematics.source }
      : null);
    setSerial(phone.serial);
    onChanged?.();
  });

  /** Starts adb's server over: a cable phone Windows can see but adb has lost comes back after this, and nothing else
   *  in adb hands a stale USB handle back. */
  const rescan = () => run("rescan", async () => {
    await api(`${BASE}/rescan`, { method: "POST" });
    onChanged?.();
  });

  const forget = (phone: PhysicalPhone) => run(`forget:${phone.serial}`, async () => {
    await api(`${BASE}/${encodeURIComponent(phone.serial)}`, { method: "DELETE" });
    if (serial === phone.serial) setSerial(null);
    onChanged?.();
  });

  const pair = () => run("pair", async () => {
    await api(`${BASE}/pair`, {
      method: "POST",
      body: JSON.stringify({
        host: form.host.trim(),
        port: Number(form.port),
        pairPort: Number(form.pairPort),
        code: form.code.trim(),
      }),
    });
    setPairing(false);
    setForm({ host: "", port: "", pairPort: "", code: "" });
    onChanged?.();
  });

  const bind = (phone: PhysicalPhone, bound: boolean) => run(`bind:${phone.serial}`, async () => {
    if (!botId) return;
    await api(`/api/bots/${encodeURIComponent(botId)}/physical-phone`, {
      method: "POST",
      body: JSON.stringify({ serial: bound ? phone.serial : null }),
    });
    onChanged?.();
  });

  const rename = (phone: PhysicalPhone) => run(`rename:${phone.serial}`, async () => {
    await api(`${BASE}/${encodeURIComponent(phone.serial)}/label`, {
      method: "POST",
      body: JSON.stringify({ label: draft.trim() || null }),
    });
    setRenaming(null);
    onChanged?.();
  });

  const resume = (phone: PhysicalPhone) => run(`resume:${phone.serial}`, async () => {
    await api(`${BASE}/${encodeURIComponent(phone.serial)}/suspend`, {
      method: "POST",
      body: JSON.stringify({ suspended: false }),
    });
    onChanged?.();
  });

  /** Measures this phone's own rhythm, then re-reads the profile so the line above stops saying "reference priors". */
  const calibrate = (phone: PhysicalPhone) => run(`calibrate:${phone.serial}`, async () => {
    const result = await api<{ fitted: string[]; frameHz: number }>(`${BASE}/${encodeURIComponent(phone.serial)}/calibrate`, {
      method: "POST",
      body: JSON.stringify({ seconds: 30 }),
    });
    const asked = await api<{ capability: { pressureSource: "calibrated" | "prior" }; kinematics: { source: "model" | "soc" | "default" } }>(
      `${BASE}/${encodeURIComponent(phone.serial)}/profile`,
    ).catch(() => null);
    if (asked) setNumbers({ pressureSource: asked.capability.pressureSource, rhythm: asked.kinematics.source });
    setNote(t("computer.android.physical.calibrateDone", { fields: result.fitted.join(", ") || result.frameHz }));
  });

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
            <Smartphone size={15} className="text-accent" /> {t("computer.android.physical.title")}
          </div>
          <span className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void rescan()}
              disabled={busy !== null}
              className="flex items-center gap-1 rounded-lg bg-control px-2.5 py-1 text-[11px] text-ink-secondary hover:text-ink disabled:opacity-50"
            >
              {busy === "rescan" ? <Loader2 size={11} className="animate-spin" /> : <RotateCw size={11} />}
              {t("computer.android.physical.rescan")}
            </button>
            <button
              type="button"
              onClick={() => setPairing((open) => !open)}
              className="rounded-lg bg-control px-2.5 py-1 text-[11px] text-ink-secondary hover:text-ink"
            >
              {t(pairing ? "computer.android.physical.cancelPair" : "computer.android.physical.pairTitle")}
            </button>
          </span>
        </div>

        {!status.available || phones.length === 0 ? (
          <>
            <div className="mt-2 text-[12px] leading-relaxed text-ink-secondary">
              {!status.available
                ? t(status.reasonCode === "adb-unavailable" ? "computer.android.physical.adbMissing" : "computer.android.physical.adbFailed")
                : t(status.scanned ? "computer.android.physical.empty" : "computer.android.physical.checking")}
            </div>
            <details className="mt-1.5">
              <summary className="cursor-pointer text-[11px] text-ink-secondary">{t("computer.android.physical.howToConnect")}</summary>
              <div className="mt-1 text-[11px] leading-relaxed text-ink-secondary">{t("computer.android.physical.howToConnectBody")}</div>
            </details>
          </>
        ) : (
          <ul className="mt-3 space-y-2">
            {phones.map((phone) => {
              const bound = Boolean(botId && (phone.boundBotIds ?? []).includes(botId));
              return (
              <li key={phone.serial} className="rounded-lg bg-inset px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink">
                    {phone.link === "wifi" ? <Wifi size={12} /> : <Usb size={12} />}
                    <span className="truncate">{label(phone)}</span>
                    <span className={phone.state === "device" ? "size-1.5 rounded-full bg-success" : "size-1.5 rounded-full bg-ink-secondary/40"} />
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {phone.state === "device" && (
                      <button
                        type="button"
                        onClick={() => void mirror(phone)}
                        disabled={busy !== null}
                        className="rounded-md bg-control px-2 py-0.5 text-[11px] text-ink hover:bg-raised-hover disabled:opacity-50"
                      >
                        {busy === `mirror:${phone.serial}` ? <Loader2 size={11} className="animate-spin" /> : t(serial === phone.serial ? "computer.android.physical.watching" : "computer.android.physical.mirror")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setRenaming(phone.serial);
                        setDraft(phone.label ?? "");
                      }}
                      aria-label={t("computer.android.physical.rename")}
                      title={t("computer.android.physical.rename")}
                      className="rounded-md px-1.5 py-0.5 text-ink-secondary hover:text-ink"
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void forget(phone)}
                      disabled={busy !== null}
                      className="rounded-md px-1.5 py-0.5 text-[11px] text-ink-secondary hover:text-danger disabled:opacity-50"
                    >
                      {t("computer.android.physical.forget")}
                    </button>
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">
                  {[stateText(phone), phone.android ? `Android ${phone.android}` : "", phone.link === "wifi" ? phone.serial : ""].filter(Boolean).join(" · ")}
                </div>
                {phone.suspended && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] leading-relaxed text-danger">
                    <span className="flex items-center gap-1"><ShieldAlert size={11} /> {t("computer.android.physical.suspended")}</span>
                    <button
                      type="button"
                      onClick={() => void resume(phone)}
                      disabled={busy !== null}
                      className="flex shrink-0 items-center gap-1 rounded-md bg-control px-1.5 py-0.5 text-ink hover:bg-raised-hover disabled:opacity-50"
                    >
                      <Undo2 size={11} /> {t("computer.android.physical.resume")}
                    </button>
                  </div>
                )}
                {isNew(phone) && (
                  <div className="mt-1 text-[11px] leading-relaxed text-warning">{t("computer.android.physical.newPhone")}</div>
                )}
                {botId && phone.state === "device" && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-secondary">
                    <span className="flex items-center gap-1">
                      {bound ? <Link2 size={11} className="text-success" /> : <Link2Off size={11} />}
                      {t(bound ? "computer.android.physical.boundHere" : "computer.android.physical.boundNobody")}
                      {!bound && (phone.boundBotIds ?? []).length > 0 && (
                        <span className="text-ink-tertiary">· {t("computer.android.physical.boundOthers", { count: (phone.boundBotIds ?? []).length })}</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => void bind(phone, !bound)}
                      disabled={busy !== null}
                      className="rounded-md bg-control px-2 py-0.5 text-ink hover:bg-raised-hover disabled:opacity-50"
                    >
                      {t(bound ? "computer.android.physical.unbind" : "computer.android.physical.bind")}
                    </button>
                  </div>
                )}
                {renaming === phone.serial && (
                  <form
                    className="mt-1.5 flex items-center gap-1.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void rename(phone);
                    }}
                  >
                    <input
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      placeholder={t("computer.android.physical.renameHint")}
                      autoComplete="off"
                      maxLength={40}
                      className="min-w-0 flex-1 rounded-md bg-raised px-2 py-1 text-[11px] text-ink outline-none placeholder:text-ink-secondary focus:ring-2 focus:ring-accent"
                    />
                    <button
                      type="submit"
                      disabled={busy !== null}
                      className="rounded-md bg-control px-2 py-1 text-[11px] text-ink hover:bg-raised-hover disabled:opacity-50"
                    >
                      {t("computer.android.physical.save")}
                    </button>
                  </form>
                )}
              </li>
              );
            })}
          </ul>
        )}

        {pairing && (
          <div className="mt-3 space-y-2 rounded-lg bg-inset p-3">
            <div className="text-[11px] leading-relaxed text-ink-secondary">{t("computer.android.physical.pairHint")}</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={form.host}
                onChange={(event) => setForm({ ...form, host: event.target.value })}
                placeholder={t("computer.android.physical.host")}
                autoComplete="off"
                className="col-span-2 rounded-lg bg-raised px-2.5 py-1.5 text-[12px] text-ink outline-none placeholder:text-ink-secondary focus:ring-2 focus:ring-accent"
              />
              <input
                value={form.port}
                onChange={(event) => setForm({ ...form, port: event.target.value.replace(/\D/g, "") })}
                placeholder={t("computer.android.physical.port")}
                inputMode="numeric"
                className="rounded-lg bg-raised px-2.5 py-1.5 text-[12px] text-ink outline-none placeholder:text-ink-secondary focus:ring-2 focus:ring-accent"
              />
              <input
                value={form.pairPort}
                onChange={(event) => setForm({ ...form, pairPort: event.target.value.replace(/\D/g, "") })}
                placeholder={t("computer.android.physical.pairPort")}
                inputMode="numeric"
                className="rounded-lg bg-raised px-2.5 py-1.5 text-[12px] text-ink outline-none placeholder:text-ink-secondary focus:ring-2 focus:ring-accent"
              />
              <input
                value={form.code}
                onChange={(event) => setForm({ ...form, code: event.target.value.replace(/\D/g, "").slice(0, 6) })}
                placeholder={t("computer.android.physical.code")}
                inputMode="numeric"
                className="col-span-2 rounded-lg bg-raised px-2.5 py-1.5 text-[12px] tracking-[0.3em] text-ink outline-none placeholder:tracking-normal placeholder:text-ink-secondary focus:ring-2 focus:ring-accent"
              />
            </div>
            <button
              type="button"
              onClick={() => void pair()}
              disabled={busy !== null || !form.host.trim() || form.code.length !== 6 || !form.port || !form.pairPort}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:brightness-110 disabled:opacity-50"
            >
              {busy === "pair" ? <Loader2 size={13} className="animate-spin" /> : null}
              {t(busy === "pair" ? "computer.android.physical.pairing" : "computer.android.physical.pair")}
            </button>
          </div>
        )}

        {error && (
          <div className="mt-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[11px] leading-relaxed text-danger">
            {error}
          </div>
        )}
      </div>

      {selected?.state === "device" && (
        <>
          <PhoneScreenPanel key={selected.serial} serial={selected.serial} name={label(selected)} basePath={BASE} />
          <details className="rounded-xl bg-card px-4 py-2.5">
            <summary className="cursor-pointer text-[11px] text-ink-secondary">
              {numbers
                ? <>
                    {t(numbers.pressureSource === "calibrated" ? "computer.android.physical.pressureCalibrated" : "computer.android.physical.pressurePrior")}
                    {" · "}
                    {t(numbers.rhythm === "default" ? "computer.android.physical.rhythmPrior" : "computer.android.physical.rhythmCalibrated")}
                  </>
                : t("computer.android.physical.calibrate")}
            </summary>
            <div className="mt-2 space-y-2">
              <div className="text-[11px] leading-relaxed text-ink-secondary">{t("computer.android.physical.calibrateNote")}</div>
              <button
                type="button"
                onClick={() => void calibrate(selected)}
                disabled={busy !== null}
                className="flex items-center gap-1.5 rounded-lg bg-control px-2.5 py-1 text-[11px] text-ink hover:bg-raised-hover disabled:opacity-50"
              >
                {busy === `calibrate:${selected.serial}` ? <Loader2 size={11} className="animate-spin" /> : null}
                {t(busy === `calibrate:${selected.serial}` ? "computer.android.physical.calibrating" : "computer.android.physical.calibrate")}
              </button>
              {note && busy === null && (
                <div className="text-[11px] leading-relaxed text-success">{note}</div>
              )}
            </div>
          </details>
        </>
      )}

      <details className="rounded-xl bg-card px-4 py-2.5">
        <summary className="cursor-pointer text-[11px] text-ink-secondary">{t("computer.android.physical.about")}</summary>
        <div className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-ink-secondary">
          <div>{t("computer.android.physical.note")}</div>
          <div>{t("computer.android.physical.bindNote")}</div>
        </div>
      </details>
    </div>
  );
}
