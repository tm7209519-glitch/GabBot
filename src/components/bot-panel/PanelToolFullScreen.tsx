// 胡扯AI 定制：面板工具的全屏视图。
// 沿用屏幕全屏（FullScreenButton 的 WatchFullScreen）的形制：fixed 覆盖层、可拖动标题栏、
// Esc 关闭、焦点回到触发按钮；内容仍由 PanelToolTab 渲染，因此与面板内是同一个工具视图。
import { useEffect, useRef } from "react";
import { Maximize2, Minimize2 } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { useCaptionChrome, useDesktopCapabilities } from "@/components/DesktopCapabilities";
import { PanelToolTab } from "@/panel-tools/registry";
import type { Bot } from "@/state/store";
import type { StoreActions } from "@/state/store-context";

/** 触发全屏的按钮，悬浮在工具右上角：不随 tab 滚动，任何面板宽度下都点得到。 */
export function PanelToolFullScreenButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-panel-tool-full-screen
      onClick={onClick}
      aria-label={t("panelTools.fullScreen")}
      title={t("panelTools.fullScreenTitle", { name })}
      className="absolute right-3 top-3 z-20 flex shrink-0 items-center gap-1.5 rounded-lg border border-hairline/40 bg-panel/90 px-2.5 py-1.5 text-[12px] text-ink-secondary shadow-sm backdrop-blur-sm hover:bg-control hover:text-ink"
    >
      <Maximize2 size={14} aria-hidden="true" />
      <span className="max-sm:hidden">{t("panelTools.fullScreen")}</span>
    </button>
  );
}

/** 覆盖整个窗口的工具视图；关闭后回到面板原来的 tab。 */
export function PanelToolFullScreen({ id, name, bot, dispatch, onClose }: {
  id: string;
  name: string;
  bot: Bot;
  dispatch: StoreActions["dispatch"];
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const exitRef = useRef<HTMLButtonElement>(null);
  const { dragProps, noDragStyle } = useCaptionChrome();
  const macInset = useDesktopCapabilities().capabilities.windowChrome === "mac-inset";
  useModalDialog(dialogRef, onClose);
  // 对话框先记下"回到全屏按钮"，再让退出按钮接管焦点。
  useEffect(() => exitRef.current?.focus(), []);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      data-panel-tool-full-screen-overlay
      className="fixed inset-0 z-[65] flex flex-col bg-app outline-none"
    >
      <header
        {...dragProps}
        className={cn("flex shrink-0 items-center gap-2 border-b border-hairline/40 bg-panel px-3 py-2", macInset && "pl-[86px]")}
      >
        <span className="min-w-0 truncate text-[13px] font-medium text-ink">{name}</span>
        <button
          ref={exitRef}
          type="button"
          style={noDragStyle}
          onClick={onClose}
          aria-label={t("desktopViewer.exitFullscreen")}
          className="ml-auto flex items-center gap-1.5 rounded-lg bg-control px-2.5 py-1.5 text-[12px] text-ink hover:bg-raised-hover focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Minimize2 size={14} aria-hidden="true" />
          <span className="max-sm:hidden">{t("desktopViewer.exitFullscreen")}</span>
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <PanelToolTab id={id} bot={bot} dispatch={dispatch} />
      </div>
    </div>
  );
}
