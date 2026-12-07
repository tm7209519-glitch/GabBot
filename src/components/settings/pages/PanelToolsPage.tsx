// 胡扯AI 定制：面板工具管理页（Settings → 面板工具）。
// 以「工具」为主列表，每个工具一个「助手配置」按钮打开弹窗，勾选哪些助手可用。
// 右上角提供「导入工具」上传 zip（manifest.json + panel.js）。
// 保存时写 bot.panelTools 并回写 store，后端 panelToolsSystemPrompt 会自动据此更新助手的系统记忆。
import { useEffect, useRef, useState } from "react";
import { LayoutGrid, Pencil, Plus, Trash2, Users } from "lucide-react";

import { api } from "@/state/api";
import { t } from "@/lib/i18n";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { SettingsGroup, SettingsRows, SettingRow, Switch } from "../../SettingsPrimitives";
import type { PanelToolMeta } from "@/panel-tools/registry";
import { unzipTextFiles } from "@/panel-tools/zip";

export function PanelToolsPage() {
  const bots = useStoreSelector((state) => state.bots);
  const [tools, setTools] = useState<PanelToolMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [configuring, setConfiguring] = useState<PanelToolMeta | null>(null);
  const [renaming, setRenaming] = useState<PanelToolMeta | null>(null);
  const [removing, setRemoving] = useState<PanelToolMeta | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const reload = () => {
    void api<{ tools: PanelToolMeta[] }>("/api/panel-tools")
      .then(({ tools }) => setTools(tools))
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  };

  useEffect(() => {
    let cancelled = false;
    void api<{ tools: PanelToolMeta[] }>("/api/panel-tools")
      .then(({ tools }) => { if (!cancelled) { setTools(tools); setLoading(false); } })
      .catch((cause) => { if (!cancelled) { setError(cause instanceof Error ? cause.message : String(cause)); setLoading(false); } });
    return () => { cancelled = true; };
  }, []);

  const visibleBots = bots.filter((bot) => !bot.hidden);

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    try {
      const files = await unzipTextFiles(await file.arrayBuffer());
      const manifestText = files.get("manifest.json");
      if (!manifestText) throw new Error("工具包缺少 manifest.json");
      const manifest = JSON.parse(manifestText);
      // panel.js 必须存在（即使 iframe 型工具也需要占位 entry 文件）。
      const entry = manifest.entry;
      if (!entry || !files.has(entry)) throw new Error(`工具包缺少入口文件 ${entry}`);
      const body: Record<string, string> = {};
      for (const [path, text] of files) body[path] = text;
      const imported = await api(`/api/panel-tools/import`, {
        method: "POST",
        body: JSON.stringify({ id: manifest.id, manifest, files: body }),
      });
      setTools((current) => {
        const existing = current.filter((tool) => tool.id !== manifest.id);
        return [...existing, imported.tool];
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (loading) {
    return <SettingsGroup block="panel-tools"><SettingsRows><SettingRow title={t("common.checking")}>{null}</SettingRow></SettingsRows></SettingsGroup>;
  }

  return (
    <>
      <SettingsGroup label={t("settings.page.panelTools")} block="panel-tools"
        actions={
          <>
            <input ref={importRef} type="file" accept=".zip,application/zip" hidden
              onChange={(event) => { void importFile(event.target.files?.[0]); event.target.value = ""; }} />
            <button type="button" className="ui-button" onClick={() => importRef.current?.click()}>
              <Plus size={14} /> {t("panelTools.import")}
            </button>
          </>
        }>
        <SettingsRows>
          {error && <SettingRow title={error} subtitle={null}>{null}</SettingRow>}
          {tools.length === 0 && !error && (
            <SettingRow title={t("panelTools.none")} subtitle={t("panelTools.noneHint")}>{null}</SettingRow>
          )}
          {tools.map((tool) => {
            const assigned = visibleBots.filter((bot) => (bot.panelTools ?? []).includes(tool.id));
            return (
              <SettingRow
                key={tool.id}
                leading={<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink/[0.06]"><LayoutGrid size={15} className="text-ink-secondary" /></span>}
                // 工具多了以后靠名称后的包名与版本对上工程目录，而不是凭显示名猜。
                title={`${tool.name}（${tool.id} ${tool.version}）`}
                subtitle={tool.description}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-ink-tertiary">{t("panelTools.assignedCount", { count: assigned.length })}</span>
                  <button type="button" className="ui-button" onClick={() => setConfiguring(tool)}>
                    <Users size={14} /> {t("panelTools.configure")}
                  </button>
                  <button type="button" className="ui-icon-button" title={t("panelTools.edit")}
                    aria-label={`${t("panelTools.edit")}: ${tool.name}`} onClick={() => setRenaming(tool)}>
                    <Pencil size={14} />
                  </button>
                  <button type="button" className="ui-icon-button" title={t("panelTools.remove")}
                    aria-label={`${t("panelTools.remove")}: ${tool.name}`} onClick={() => setRemoving(tool)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </SettingRow>
            );
          })}
        </SettingsRows>
      </SettingsGroup>

      {configuring && (
        <ToolConfigDialog
          tool={configuring}
          bots={visibleBots}
          onClose={() => setConfiguring(null)}
          onApplied={reload}
        />
      )}

      {renaming && (
        <RenameToolDialog
          tool={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={(tool) => {
            setTools((current) => current.map((candidate) => candidate.id === tool.id ? { ...candidate, ...tool } : candidate));
            setRenaming(null);
          }}
        />
      )}

      {removing && (
        <RemoveToolDialog
          tool={removing}
          assignedCount={visibleBots.filter((bot) => (bot.panelTools ?? []).includes(removing.id)).length}
          onClose={() => setRemoving(null)}
          onRemoved={() => { setRemoving(null); reload(); }}
        />
      )}
    </>
  );
}

/** 编辑工具信息：显示名与描述都可改，id 不变，助手分配与升级关系不受影响。 */
function RenameToolDialog({ tool, onClose, onRenamed }: {
  tool: PanelToolMeta;
  onClose: () => void;
  onRenamed: (tool: PanelToolMeta) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, onClose);
  const [name, setName] = useState(tool.name);
  const [description, setDescription] = useState(tool.description);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const trimmed = name.trim();
  const trimmedDescription = description.trim();
  const changed = trimmed !== tool.name || trimmedDescription !== tool.description;
  const valid = Boolean(trimmed) && Boolean(trimmedDescription);

  const save = async () => {
    if (saving || !valid || !changed) return;
    setSaving(true);
    setError("");
    try {
      const { tool: updated } = await api<{ tool: PanelToolMeta }>(
        `/api/panel-tools/${encodeURIComponent(tool.id)}`,
        { method: "PATCH", body: JSON.stringify({ name: trimmed, description: trimmedDescription }), timeoutMs: 20_000 },
      );
      onRenamed(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  };

  return (
    <div className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("panelTools.edit")}
        className="ui-modal animate-pop-in flex w-[min(520px,calc(100vw-32px))] flex-col overflow-hidden text-ink outline-none">
        <div className="px-5 py-4">
          <h2 className="text-[17px] font-semibold text-ink">{t("panelTools.edit")}</h2>
          <p className="mt-1 text-[13px] text-ink-secondary">{t("panelTools.editHint", { id: tool.id, version: tool.version })}</p>
        </div>
        <div className="ui-modal-divider shrink-0" />
        <div className="flex flex-col gap-4 px-5 py-4">
          {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-ink">{t("panelTools.nameLabel")}</span>
            <input
              autoFocus
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void save(); } }}
              className="w-full rounded-lg bg-ink/[0.06] px-3 py-2 text-[14px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-ink">{t("panelTools.descriptionLabel")}</span>
            <textarea
              value={description}
              maxLength={4000}
              rows={5}
              onChange={(event) => setDescription(event.target.value)}
              aria-describedby="panel-tool-description-hint"
              className="w-full resize-y rounded-lg bg-ink/[0.06] px-3 py-2 text-[14px] leading-5 text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            />
            <span id="panel-tool-description-hint" className="text-[12px] text-ink-tertiary">
              {t("panelTools.descriptionHint")}
            </span>
          </label>
        </div>
        <div className="ui-modal-divider shrink-0" />
        <div className="flex items-center justify-end gap-2 px-5 py-3">
          <button type="button" className="ui-button" disabled={saving} onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className="ui-button ui-button-primary" disabled={saving || !valid || !changed}
            onClick={() => void save()}>{t("common.save")}</button>
        </div>
      </div>
    </div>
  );
}

/** 删除确认：移除工具注册与安装目录，并从所有助手的分配里摘掉。 */
function RemoveToolDialog({ tool, assignedCount, onClose, onRemoved }: {
  tool: PanelToolMeta;
  assignedCount: number;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, onClose);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/panel-tools/${encodeURIComponent(tool.id)}`, { method: "DELETE", timeoutMs: 20_000 });
      onRemoved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };

  return (
    <div className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("panelTools.remove")}
        className="ui-modal animate-pop-in flex w-[min(440px,calc(100vw-32px))] flex-col overflow-hidden text-ink outline-none">
        <div className="px-5 py-4">
          <h2 className="text-[17px] font-semibold text-ink">{t("panelTools.remove")}「{tool.name}」？</h2>
          <p className="mt-1 text-[13px] leading-5 text-ink-secondary">
            {assignedCount > 0
              ? t("panelTools.removeHintAssigned", { count: assignedCount })
              : t("panelTools.removeHint")}
          </p>
        </div>
        <div className="ui-modal-divider shrink-0" />
        {error && <p role="alert" className="px-5 py-3 text-[13px] text-danger">{error}</p>}
        <div className="flex items-center justify-end gap-2 px-5 py-3">
          <button type="button" className="ui-button" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className="ui-button ui-button-primary" disabled={busy} onClick={() => void remove()}>
            {t("panelTools.remove")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 助手配置弹窗：勾选哪些助手可以使用这个工具。应用时逐个写 bot.panelTools 并回写 store。 */
function ToolConfigDialog({ tool, bots, onClose, onApplied }: {
  tool: PanelToolMeta;
  bots: import("@/state/store").Bot[];
  onClose: () => void;
  onApplied: () => void;
}) {
  const dispatch = useStoreDispatch();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, onClose);

  const [selected, setSelected] = useState<Set<string>>(() =>
    new Set(bots.filter((bot) => (bot.panelTools ?? []).includes(tool.id)).map((bot) => bot.id)));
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
      // 逐个写：PUT /api/bots/:id/panel-tools 会更新 bot.panelTools。
      for (const bot of bots) {
        const enabled = selected.has(bot.id);
        const current = bot.panelTools ?? [];
        const already = current.includes(tool.id);
        if (enabled === already) continue;
        const next = enabled ? [...new Set([...current, tool.id])] : current.filter((id) => id !== tool.id);
        const answer = await api<{ panelTools: string[] }>(`/api/bots/${encodeURIComponent(bot.id)}/panel-tools`, {
          method: "PUT",
          body: JSON.stringify({ panelTools: next }),
          timeoutMs: 20_000,
        });
        // 回写 store：后端 panelToolsSystemPrompt 据此更新系统记忆，前端据此显示 tab。
        // store 回写失败不该让整次应用失败——磁盘已经写成功，下一次快照会同步。
        try {
          dispatch({ type: "botPatched", bot: { ...bot, panelTools: answer.panelTools } });
        } catch (cause) {
          console.warn("[panel-tools] could not patch the local bot state", cause);
        }
      }
      onApplied();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  };

  return (
    <div
      className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`${tool.name} · ${t("panelTools.configure")}`}
        className="ui-modal animate-pop-in flex max-h-[min(640px,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] flex-col overflow-hidden text-ink outline-none">
        <div className="flex items-center justify-between px-5 py-4">
          <h2 className="text-[17px] font-semibold text-ink">{tool.name}</h2>
        </div>
        <div className="ui-modal-divider shrink-0" />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-3">
          {error && <p role="alert" className="mb-3 text-[13px] text-danger">{error}</p>}
          <p className="text-[13px] text-ink-secondary">{t("panelTools.configureHint", { name: tool.name })}</p>
          <div className="mt-3 flex flex-col gap-0.5">
            {bots.map((bot) => (
              <div key={bot.id} className="flex min-h-11 items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{bot.name}</span>
                <Switch checked={selected.has(bot.id)} aria-label={`${bot.name}: ${tool.name}`}
                  disabled={saving} onClick={() => toggle(bot.id)} />
              </div>
            ))}
          </div>
        </div>
        <div className="ui-modal-divider shrink-0" />
        <div className="flex items-center justify-end gap-2 px-5 py-3">
          <button type="button" className="ui-button" disabled={saving} onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className="ui-button ui-button-primary" disabled={saving} onClick={() => void apply()}>
            {t("common.apply")}
          </button>
        </div>
      </div>
    </div>
  );
}
