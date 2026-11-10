// 临时验证页：把真实助手按真实尺寸摆出来，肉眼确认「颜色之外的识别维度」确实生效。
import { createRoot } from "react-dom/client";
import { BotAvatar } from "../../src/components/Avatar";
import { CursorAvatar } from "../../src/components/CursorAvatar";
import { MASCOT_BODIES } from "../../shared/mascot-bodies";
import { MAUS_COLORS, MASCOT_ACCESSORIES, MASCOT_TEXTURES, mascotAccessoryFor, mascotTextureFor, stateForBot, type MausColor } from "../../src/lib/mascot";
import "../../src/styles.css";

const REAL_BOTS: Array<{ name: string; color: MausColor; body?: string }> = [
  { name: "Pearl", color: "coral", body: "h" },
  { name: "Taffy", color: "cyan", body: "h" },
  { name: "Sunny", color: "purple", body: "cursor" },
  { name: "MausBot", color: "chrome" },
];

// BotAvatar 需要完整的 Bot 形状，这里只喂头像相关的字段。
const asBot = (b: (typeof REAL_BOTS)[number]) => ({
  id: b.name,
  name: b.name,
  color: b.color,
  mascotBody: b.body,
  mascotFaceColor: null,
  avatarCrop: null,
  avatarUrl: null,
  avatarZoom: 1,
  avatarFocusX: 0.5,
  avatarFocusY: 0.5,
}) as never;

/** 和 BotAvatar 内部同一条规则：身体装不下头顶件就退到贴脸件，表里必须显示真正生效的那件。 */
const accessoryOf = (b: (typeof REAL_BOTS)[number]) =>
  mascotAccessoryFor(
    b.name,
    b.color,
    MASCOT_BODIES[(b.body ?? "h") as keyof typeof MASCOT_BODIES]?.maxFaceZoom ?? 1
  );

const SIZES = [20, 26, 32, 44, 64, 96];

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 28 }}>
      <h2 style={{ font: "600 13px system-ui", letterSpacing: ".06em", textTransform: "uppercase", color: "#6b7280", margin: "0 0 10px" }}>{title}</h2>
      {children}
    </section>
  );
}

function App() {
  return (
    <div style={{ padding: 28, background: "#f6f7f9", minHeight: "100vh", font: "13px system-ui" }}>
      <h1 style={{ font: "600 20px system-ui", margin: "0 0 4px" }}>Maus 头像识别度验证</h1>
      <p style={{ color: "#6b7280", margin: "0 0 26px" }}>
        左列是同色对照：同一颜色下，纹理仍然能区分。右表列出每个助手的实际纹理与表情。
      </p>

      <Row title="真实助手 · 各尺寸（静止帧）">
        <div style={{ display: "flex", gap: 26, alignItems: "flex-end", flexWrap: "wrap" }}>
          {REAL_BOTS.map((b) => (
            <div key={b.name} style={{ textAlign: "center" }}>
              <div style={{ display: "flex", gap: 12, alignItems: "flex-end" }}>
                {SIZES.map((s) => (
                  <div key={s} style={{ textAlign: "center" }}>
                    <BotAvatar bot={asBot(b)} size={s} animated={false} state={stateForBot({ ...b, messages: [] })} />
                    <div style={{ color: "#9ca3af", fontSize: 10, marginTop: 4 }}>{s}</div>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 8, fontWeight: 600 }}>{b.name}</div>
              <div style={{ color: "#9ca3af", fontSize: 11 }}>{b.color}</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="同色对照 · 同一颜色（blue）下 8 种纹理">
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {MASCOT_TEXTURES.map((t) => (
            <div key={t} style={{ textAlign: "center", background: "#fff", padding: 12, borderRadius: 10 }}>
              <CursorAvatar silhouette={MASCOT_BODIES.h} gradient={[MAUS_COLORS.blue, MAUS_COLORS.blue, "#2a5fb0"]} size={56} texture={t} />
              <div style={{ fontSize: 11, marginTop: 6, color: "#4b5563" }}>{t}</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="表情差异 · 每个助手用自己派生的常态表情">
        <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
          {REAL_BOTS.map((b) => (
            <div key={b.name} style={{ textAlign: "center" }}>
              <CursorAvatar silhouette={MASCOT_BODIES.h} gradient={[MAUS_COLORS[b.color], MAUS_COLORS[b.color], "#333"]} size={84} texture={mascotTextureFor(b.name, b.color)} state={stateForBot({ ...b, messages: [] })} />
              <div style={{ fontWeight: 600, marginTop: 6 }}>{b.name}</div>
              <div style={{ color: "#9ca3af", fontSize: 11 }}>{stateForBot({ ...b, messages: [] })}</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="形状差异 · 同一颜色（blue）下 7 种配件，H 打底">
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {MASCOT_ACCESSORIES.map((a) => (
            <div key={a} style={{ textAlign: "center", background: "#fff", padding: 12, borderRadius: 10 }}>
              <CursorAvatar silhouette={MASCOT_BODIES.h} gradient={[MAUS_COLORS.blue, MAUS_COLORS.blue, "#2a5fb0"]} size={72} accessory={a} />
              <div style={{ fontSize: 11, marginTop: 6, color: "#4b5563" }}>{a}</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="配件 × 尺寸 · 小头像上是否还认得出">
        <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
          {MASCOT_ACCESSORIES.filter((a) => a !== "none").map((a) => (
            <div key={a} style={{ textAlign: "center" }}>
              <div style={{ display: "flex", gap: 12, alignItems: "flex-end" }}>
                {[20, 32, 44, 64].map((s) => (
                  <CursorAvatar key={s} silhouette={MASCOT_BODIES.h} gradient={[MAUS_COLORS.blue, MAUS_COLORS.blue, "#2a5fb0"]} size={s} accessory={a} texture="dots" />
                ))}
              </div>
              <div style={{ fontSize: 11, marginTop: 6, color: "#4b5563" }}>{a}</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="配件 · 各体型适配（64px）">
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {(["h", "cursor", "circle", "squircle", "capsule", "drop", "shield", "hexagon", "diamond", "star", "blob"] as const).map((body) => (
            <div key={body} style={{ textAlign: "center", background: "#fff", padding: 10, borderRadius: 10 }}>
              <CursorAvatar silhouette={MASCOT_BODIES[body]} gradient={[MAUS_COLORS.purple, MAUS_COLORS.purple, "#3b1f7a"]} size={64} accessory="cap" />
              <div style={{ fontSize: 11, marginTop: 6, color: "#4b5563" }}>{body}</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="放大对比 · 同一体型下 1.0 与 1.15">
        <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
          {(["h", "cursor", "star", "squircle", "circle"] as const).map((body) => (
            <div key={body} style={{ textAlign: "center", background: "#fff", padding: 12, borderRadius: 10 }}>
              <div style={{ display: "flex", gap: 16, alignItems: "flex-end" }}>
                {[1, 1.15].map((z) => (
                  <div key={z} style={{ textAlign: "center" }}>
                    <CursorAvatar silhouette={MASCOT_BODIES[body]} gradient={[MAUS_COLORS.coral, MAUS_COLORS.coral, "#8a2b2b"]} size={64} faceScale={z} />
                    <div style={{ fontSize: 10, color: "#9ca3af", marginTop: 4 }}>×{z}</div>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 11, marginTop: 6, color: "#4b5563" }}>{body}（上限 ×{MASCOT_BODIES[body].maxFaceZoom}）</div>
            </div>
          ))}
        </div>
      </Row>

      <Row title="分配表">
        <table style={{ borderCollapse: "collapse", background: "#fff", borderRadius: 8, overflow: "hidden" }}>
          <thead>
            <tr style={{ background: "#eef0f4", textAlign: "left" }}>
              <th style={{ padding: "8px 14px" }}>助手</th>
              <th style={{ padding: "8px 14px" }}>颜色</th>
              <th style={{ padding: "8px 14px" }}>纹理</th>
              <th style={{ padding: "8px 14px" }}>配件</th>
              <th style={{ padding: "8px 14px" }}>常态表情</th>
            </tr>
          </thead>
          <tbody>
            {REAL_BOTS.map((b) => (
              <tr key={b.name} style={{ borderTop: "1px solid #eef0f4" }}>
                <td style={{ padding: "8px 14px", fontWeight: 600 }}>{b.name}</td>
                <td style={{ padding: "8px 14px" }}>{b.color}</td>
                <td style={{ padding: "8px 14px" }}>{mascotTextureFor(b.name, b.color)}</td>
                <td style={{ padding: "8px 14px" }}>{accessoryOf(b)}</td>
                <td style={{ padding: "8px 14px" }}>{stateForBot({ ...b, messages: [] })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Row>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
