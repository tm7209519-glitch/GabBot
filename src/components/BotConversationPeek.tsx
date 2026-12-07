import { useEffect, useRef } from "react";
import { ArrowUpRight, MessagesSquare, X } from "lucide-react";

import { t } from "@/lib/i18n";
import { peekLines } from "@/lib/conversation-peek";
import { showToolCallsEnabled } from "@/lib/feature-flags";
import { useStore, openBot } from "@/state/store";
import { BotAvatar } from "./Avatar";
import { useShowThreads } from "@/lib/thread-preferences";



/**
 * One assistant's conversation, on the right of the Team map.
 *
 * The map's "conversation" card used to switch the whole window to that chat, which lost the map. Here the peek stays
 * beside it: the last exchanges, and one button to open the real conversation when the person wants to type.
 */
export function BotConversationPeek({ botId }: { botId: string }) {
  const { state, dispatch } = useStore();
  const showThreads = useShowThreads();
  const bot = state.bots.find((entry) => entry.id === botId);
  const endRef = useRef<HTMLDivElement>(null);
  const showToolCalls = showToolCallsEnabled(state.config);
  const lines = peekLines(bot?.messages ?? [], showToolCalls);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [lines.length, botId]);

  const close = () => dispatch({ type: "peekConversation", botId: null });

  if (!bot) return null;
  return (
    <aside
      className="animate-panel-in relative flex h-full w-[min(440px,42vw)] shrink-0 flex-col border-l border-hairline/40 bg-panel max-md:absolute max-md:inset-0 max-md:z-40 max-md:w-full!"
      data-conversation-peek={botId}
      aria-label={t("mapPeek.aria", { name: bot.name })}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-hairline/40 px-4 py-3">
        <BotAvatar bot={bot} size={22} animated={false} motion="none" motionKey={0} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{bot.name}</span>
        <button
          type="button"
          className="ui-button"
          onClick={() => {
            close();
            openBot(dispatch, bot, showThreads);
          }}
        >
          <ArrowUpRight size={13} /> {t("mapPeek.open")}
        </button>
        <button type="button" className="ui-icon-button" onClick={close} aria-label={t("common.close")}>
          <X size={14} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {lines.length === 0 ? (
          <p className="flex items-center gap-2 text-[12px] text-ink-secondary">
            <MessagesSquare size={14} /> {t("mapPeek.empty")}
          </p>
        ) : (
          <ol className="flex flex-col gap-2.5">
            {lines.map((line) => (
              <li key={line.id} className={line.role === "user" ? "self-end text-right" : "self-start"}>
                <p
                  className={
                    line.role === "user"
                      ? "inline-block max-w-full whitespace-pre-wrap break-words rounded-xl bg-accent/12 px-3 py-1.5 text-left text-[12.5px] leading-[1.55] text-ink"
                      : "inline-block max-w-full whitespace-pre-wrap break-words rounded-xl bg-control/60 px-3 py-1.5 text-[12.5px] leading-[1.55] text-ink"
                  }
                >
                  {line.text}
                </p>
              </li>
            ))}
          </ol>
        )}
        <div ref={endRef} />
      </div>
    </aside>
  );
}
