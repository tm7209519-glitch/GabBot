import { useState } from "react";
import { Sparkles } from "lucide-react";
import "./ui-tokens.css";
import "./panel.css";

export interface PanelToolProps {
  bot: { id: string; name: string; section?: string };
  api: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  t: (key: string, params?: Record<string, string | number>) => string;
  dispatch: (action: unknown) => void;
  /** manifest.json 声明 hostCapabilities: ["model"] 时可用。 */
  model?: {
    generate(input: { prompt: string; system?: string; signal?: AbortSignal }): Promise<{
      text: string;
      model: { instanceId: string; model: string };
    }>;
  };
}

export default function Panel({ bot }: PanelToolProps) {
  const [clicks, setClicks] = useState(0);
  return (
    <main className="pt-page demo-panel">
      <header className="pt-page-header">
        <div className="pt-page-heading">
          <h1>你好，{bot.name}</h1>
          <p>这个界面来自独立开发的面板工具。</p>
        </div>
      </header>
      <section className="pt-section" aria-labelledby="demo-title">
        <div className="pt-section-header"><h2 id="demo-title">开发预览</h2></div>
        <div className="pt-card">
          <p>界面共享主应用的 React、图标与设计规范。</p>
          <button type="button" className="ui-button ui-button-primary" onClick={() => setClicks((count) => count + 1)}>
            <Sparkles size={16} aria-hidden="true" /> 验证交互 {clicks > 0 ? `· ${clicks}` : ""}
          </button>
        </div>
      </section>
      <small>修改 src/panel.tsx 后重新构建，再导入同 id 的新版本即可升级。</small>
    </main>
  );
}
