// 真机设置：扫描这台电脑上已连接的真机，然后把每台真机分配给任意多个助手。
//
// 一台真机可以同时给多个助手用（服务器端的 boundBotIds 是一张列表）；一个助手一次只能用一台真机（绑定到新真机时
// 会从旧真机上解绑）。这里模仿「面板工具」页：以真机为主列，每台机一个「分配助手」弹窗勾选助手。
import { useRef, useState } from "react";
import { RotateCw, Smartphone, Usb, Wifi } from "lucide-react";

import { api } from "@/state/api";
import { useStoreSelector } from "@/state/store-select";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { SettingsGroup, SettingsRows, SettingRow, Switch } from "../../SettingsPrimitives";
import { label, stateText, usePhysicalPhones } from "../../PhysicalPhoneSection";
import type { PhysicalPhone } from "@/types/ogb";

const BASE = "/api/physical-phones";

export function PhysicalPhonesPage() {
  const physical = usePhysicalPhones();
  const bots = useStoreSelector((state) => state.bots);
  const visibleBots = bots.filter((bot) => !bot.hidden);
  const [assigning, setAssigning] = useState<PhysicalPhone | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [error, setError] = useState("");

  const rescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    setError("");
    try {
      await api(`${BASE}/rescan`, { method: "POST" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRescanning(false);
      physical.refresh();
    }
  };

  return (
    <>
      <SettingsGroup
        label={t("settings.page.physicalPhones")}
        block="physical-phones"
        actions={
          <button type="button" className="ui-button" onClick={() => void rescan()} disabled={rescanning}>
            <RotateCw size={14} className={rescanning ? "animate-spin" : ""} /> {t("physicalPhones.rescan")}
          </button>
        }
      >
        <SettingsRows>
          {error && <SettingRow title={error} subtitle={null}>{null}</SettingRow>}
          {!physical.scanned && (
            <SettingRow title={t("computer.android.physical.checking")} subtitle={null}>{null}</SettingRow>
          )}
          {physical.scanned && physical.phones.length === 0 && !error && (
            <SettingRow title={t("physicalPhones.none")} subtitle={t("physicalPhones.noneHint")}>{null}</SettingRow>
          )}
          {physical.phones.map((phone) => {
            const count = (phone.boundBotIds ?? []).length;
            return (
              <SettingRow
                key={phone.serial}
                leading={<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink/[0.06]"><Smartphone size={15} className="text-ink-secondary" /></span>}
                title={label(phone)}
                subtitle={
                  <span className="flex items-center gap-1.5">
                    {phone.link === "wifi" ? <Wifi size={11} /> : <Usb size={11} />}
                    {stateText(phone)}
                    {phone.android ? ` · Android ${phone.android}` : ""}
                  </span>
                }
              >
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-ink-tertiary">
                    {count > 0 ? t("physicalPhones.assigned", { count }) : t("physicalPhones.unassigned")}
                  </span>
                  <button type="button" className="ui-button" onClick={() => setAssigning(phone)}>
                    {t("physicalPhones.assign")}
                  </button>
                </div>
              </SettingRow>
            );
          })}
        </SettingsRows>
      </SettingsGroup>

      <SettingsGroup label={t("physicalPhones.guide")} block="physical-phones-guide" description={t("physicalPhones.guideLine")}>
        <SettingsRows>
          <GuideRow index="1" text={t("computer.android.step1")} />
          <GuideRow
            index="2"
            text={t("computer.android.step2")
              .split(/(\{buildNumber\}|\{usbDebugging\})/)
              .map((part) => (part === "{buildNumber}" ? t("computer.android.buildNumber") : part === "{usbDebugging}" ? t("computer.android.usbDebugging") : part))
              .join("")}
          />
          <GuideRow
            index="3"
            text={`${t("computer.android.step3a")}「${t("computer.android.allowUsbDebugging")}」${t("computer.android.step3b")}`}
          />
          <SettingRow title={t("computer.android.agentNote")} subtitle={null}>{null}</SettingRow>
        </SettingsRows>
      </SettingsGroup>

      {assigning && (
        <PhoneAssignDialog
          phone={assigning}
          bots={visibleBots}
          onClose={() => setAssigning(null)}
          onApplied={() => {
            setAssigning(null);
            physical.refresh();
          }}
        />
      )}
    </>
  );
}

/** 一行连接步骤，序号用圆圈标出。 */
function GuideRow({ index, text }: { index: string; text: string }) {
  return (
    <SettingRow
      title={text}
      leading={<span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-white">{index}</span>}
    >
      {null}
    </SettingRow>
  );
}

function PhoneAssignDialog({ phone, bots, onClose, onApplied }: {
  phone: PhysicalPhone;
  bots: import("@/state/store").Bot[];
  onClose: () => void;
  onApplied: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, onClose);

  const [selected, setSelected] = useState<Set<string>>(() => new Set(phone.boundBotIds ?? []));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = (botId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(botId)) next.delete(botId); else next.add(botId);
      return next;
    });
  };

  const apply = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await api<{ ok: boolean; bots: string[] }>(`${BASE}/${encodeURIComponent(phone.serial)}/bots`, {
        method: "PUT",
        body: JSON.stringify({ bots: [...selected] }),
        timeoutMs: 20_000,
      });
      onApplied();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  };

  return (
    <div className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`${label(phone)} · ${t("physicalPhones.assign")}`}
        className="ui-modal animate-pop-in flex max-h-[min(640px,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] flex-col overflow-hidden text-ink outline-none">
        <div className="flex items-center justify-between px-5 py-4">
          <h2 className="text-[17px] font-semibold text-ink">{label(phone)}</h2>
        </div>
        <div className="ui-modal-divider shrink-0" />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-3">
          {error && <p role="alert" className="mb-3 text-[13px] text-danger">{error}</p>}
          <p className="text-[13px] text-ink-secondary">{t("physicalPhones.configureHint")}</p>
          <div className="mt-3 flex flex-col gap-0.5">
            {bots.map((bot) => (
              <div key={bot.id} className="flex min-h-11 items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{bot.name}</span>
                <Switch checked={selected.has(bot.id)} aria-label={`${bot.name}: ${label(phone)}`} disabled={saving} onClick={() => toggle(bot.id)} />
              </div>
            ))}
          </div>
        </div>
        <div className="ui-modal-divider shrink-0" />
        <div className="flex justify-end gap-2 px-5 py-3">
          <button type="button" className="ui-button" onClick={onClose} disabled={saving}>{t("common.cancel")}</button>
          <button type="button" className="ui-button ui-button-primary" onClick={() => void apply()} disabled={saving}>
            {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
