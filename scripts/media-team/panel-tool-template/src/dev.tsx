import React from "react";
import { createRoot } from "react-dom/client";
import Panel, { type PanelToolProps } from "./panel";

const props: PanelToolProps = {
  bot: { id: "preview", name: "预览助手", section: "运营部" },
  api: async <T,>() => ({ preview: true } as T),
  t: (key) => key,
  dispatch: () => {},
  // 仅独立预览使用；正式工具包由主应用按 manifest 的 hostCapabilities 注入真实模型桥。
  model: {
    generate: async ({ prompt }) => ({
      text: `模型预览结果：${prompt.slice(0, 80)}`,
      model: { instanceId: "preview", model: "mock-model" },
    }),
  },
};

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><Panel {...props} /></React.StrictMode>,
);
