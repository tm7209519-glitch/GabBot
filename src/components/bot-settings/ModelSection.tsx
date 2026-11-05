import { EffortRow, ModelPicker } from "../ModelPicker";
import { X } from "lucide-react";
import { useStore, type Bot } from "@/state/store";
import { useBotEditor } from "./BotEditorContext";
import { ProposalStatus } from "./ProposalStatus";
import { ThreadModelsLine } from "../ThreadModelsLine";
import { t } from "@/lib/i18n";
import { Select } from "../Select";

export function ModelSection({ bot }: { bot: Bot }) {
  const { state, dispatch } = useStore();
  const { draft } = useBotEditor();
  const modelVariants = state.instances.find((instance) => instance.instanceId === bot.modelSelection.instanceId)?.capabilities?.modelVariants;
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl bg-card p-4">
        <ModelPicker
          bot={bot}
          contained
          label={
            <div>
              <div className="text-[15px] font-medium text-ink">{t("model.section.default")}</div>
              <div className="mt-0.5 text-[13px] text-ink-secondary">
                {draft ? t("model.section.starting") : t("model.section.threads")}
              </div>
              <ProposalStatus bot={bot} kind="chief" />
            </div>
          }
        />
        {!draft && <ThreadModelsLine bot={bot} className="mt-3" />}
        {!draft && <div className="mt-3 text-[13px] text-ink-secondary">{t("model.section.installationDefault")}</div>}
      </div>

      <EffortRow
        bot={bot}
        className="rounded-xl bg-card p-4"
        label={
          <div>
            <div className="text-[15px] font-medium text-ink">{modelVariants ? t("model.simple.reasoning") : t("model.section.effort")}</div>
            {/* Codex applies a level to the whole thread and cannot take one back, so this says what the app sends, not where the engine ends up. */}
            <div className="mt-0.5 text-[13px] text-ink-secondary">
              {modelVariants ? (draft ? t("model.section.startingReasoning") : t("model.section.threads")) : t(bot.modelSelection.effort ? "model.section.effortHelp" : "model.section.effortHelpDefault")}
            </div>
            <ProposalStatus bot={bot} kind="chief" />
          </div>
        }
      />
      {!draft && <FallbackChain bot={bot} onChange={(fallback) => dispatch({ type: "updateBot", botId: bot.id, patch: { fallback } })} />}
      {!draft && state.config?.cacheKeepWarm && (
        <KeepWarmRow bot={bot} workspaceOn={state.config.cacheKeepWarm.enabled}
          onChange={(cacheKeepWarm) => dispatch({ type: "updateBot", botId: bot.id, patch: { cacheKeepWarm } })} />
      )}
    </div>
  );
}

function KeepWarmRow({ bot, workspaceOn, onChange }: { bot: Bot; workspaceOn: boolean; onChange: (value: boolean | null) => void }) {
  const value = bot.cacheKeepWarm === true ? "on" : bot.cacheKeepWarm === false ? "off" : "follow";
  return (
    <div className="rounded-xl bg-card p-4">
      <label htmlFor="bot-cache-keepwarm" className="text-[15px] font-medium text-ink">{t("bot.keepWarm.title")}</label>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{t("bot.keepWarm.help")}</div>
      <Select className="mt-3 max-w-full" id="bot-cache-keepwarm" value={value}
        onChange={(event) => onChange(event.target.value === "on" ? true : event.target.value === "off" ? false : null)}>
        <option value="follow">{t("bot.keepWarm.follow", { state: t(workspaceOn ? "bot.keepWarm.on" : "bot.keepWarm.off") })}</option>
        <option value="on">{t("bot.keepWarm.on")}</option>
        <option value="off">{t("bot.keepWarm.off")}</option>
      </Select>
    </div>
  );
}

// 胡扯AI 定制：备用模型固定展示内置渠道(openaiCompat)一行——无序号、无「添加AI...」入口。
// 模型列保留下拉，但选项只来自内置渠道(openaiCompat)的模型列表。
// 链为空时兜底展示内置实例的默认模型（纯展示，不写数据）；兜底行删按钮为无操作，切换模型时才真正写入数据。
// 原有的多渠道添加/选择逻辑（taken/offeredBy/freeModel/available/add/modelsOf）已移除，见 git 历史。
const FALLBACK_INSTANCE_ID = "openaiCompat";

export function FallbackChain({ bot, onChange }: { bot: Bot; onChange: (fallback: Bot["fallback"]) => void }) {
  const { state } = useStore();
  const chain = bot.fallback ?? [];
  const nameOf = (instanceId: string) => state.instances.find((instance) => instance.instanceId === instanceId)?.displayName ?? instanceId;
  const builtIn = state.instances.find((instance) => instance.instanceId === FALLBACK_INSTANCE_ID && instance.snapshot.state === "available");
  const modelOptions = builtIn?.models.options.filter((option) => !option.orgBlocked) ?? [];
  const display: NonNullable<Bot["fallback"]> = chain.length > 0 ? chain
    : builtIn ? [{ instanceId: builtIn.instanceId, model: builtIn.models.default }] : [];
  const pick = (entry: NonNullable<Bot["fallback"]>[number], index: number, model: string) => {
    if (chain.length > 0) onChange(chain.map((candidate, at) => at === index ? { ...candidate, model } : candidate));
    else onChange([{ instanceId: entry.instanceId, model }]);
  };

  return (
    <div className="rounded-xl bg-card p-4">
      <div className="text-[15px] font-medium text-ink">{t("model.fallback.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">
        {t("model.fallback.uses")}
      </div>
      {display.length > 0 && (
        <ol className="mt-3 flex flex-col gap-1">
          {display.map((entry, index) => (
            <li key={index} className="flex items-center gap-2 rounded-lg bg-inset px-3 py-1.5 text-[13px]">
              <span className="min-w-0 flex-1 truncate text-ink">{nameOf(entry.instanceId)}</span>
              <Select size="sm" className="max-w-[45%] shrink-0" value={entry.model}
                aria-label={t("model.fallback.model", { name: nameOf(entry.instanceId) })}
                onChange={(event) => pick(entry, index, event.target.value)}>
                {modelOptions.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                {!modelOptions.some((model) => model.id === entry.model) && <option value={entry.model} disabled>{entry.model}</option>}
              </Select>
              <button
                type="button"
                onClick={() => { if (chain.length > 0) onChange(chain.filter((_, at) => at !== index)); }}
                aria-label={t("model.fallback.remove", { name: nameOf(entry.instanceId) })}
                className="shrink-0 rounded p-0.5 text-ink-secondary hover:text-ink"
              >
                <X size={13} />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
