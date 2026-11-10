import { CURSOR_STATES, type CursorState } from "@/components/CursorAvatar";
import { botShowsUnread } from "./bot-unread";
import { lastNonReceipt } from "./receipts";
import type { MausColor } from "../../shared/wire";
import type { LocaleKey } from "@/locales";

export { MAUS_COLOR_NAMES, type MausColor } from "../../shared/wire";

export type MausState = CursorState;
export const MAUS_STATES = CURSOR_STATES;

/** CursorAvatar ships French group labels; these mirror its STATE_GROUPS memberships exactly. */
export const STATE_GROUPS = {
  Lifecycle: ["sleeping", "waking", "idle", "listening", "thinking", "searching", "working"],
  Reactions: [
    "excited",
    "surprised",
    "suspicious",
    "angry",
    "drowsy",
    "happy",
    "curious",
    "confused",
    "bored",
    "proud",
    "shy",
    "sad",
    "laughing",
    "scared",
    "playful",
    "celebrate",
  ],
  "Agent morphs": ["orbit", "radar", "progress"],
  "Product cycle": [
    "spawning",
    "humming",
    "loading",
    "dictating",
    "writing",
    "sending",
    "receiving",
    "uploading",
    "notifying",
    "alerting",
    "dragging",
    "bouncing",
    "powering-down",
  ],
} satisfies Record<string, MausState[]>;

export const MAUS_COLORS = {
  green: "#009957",
  blue: "#377FE6",
  red: "#D94B52",
  orange: "#E78531",
  purple: "#8057C8",
  cyan: "#0EA5C6",
  pink: "#D84F8B",
  yellow: "#D8A729",
  teal: "#01A492",
  coral: "#E5634E",
  silver: "#A8ADB4",
  chrome: "#B3BAC4",
} satisfies Record<MausColor, string>;

export const MAUS_COLOR_LABEL = {
  green: "mascotColor.green", blue: "mascotColor.blue", red: "mascotColor.red", orange: "mascotColor.orange",
  purple: "mascotColor.purple", cyan: "mascotColor.cyan", pink: "mascotColor.pink", yellow: "mascotColor.yellow",
  teal: "mascotColor.teal", coral: "mascotColor.coral", silver: "mascotColor.silver",
  chrome: "mascotColor.chrome",
} as const satisfies Record<MausColor, LocaleKey>;

export const CHROME_GRADIENT: [string, string, string] = ["#F1F4F7", "#AEB8C3", "#66717E"];
export const CHROME_EYES = "#1E2833";

export function colorSwatch(color: MausColor): string {
  if (color !== "chrome") return MAUS_COLORS[color];
  const [light, mid, edge] = CHROME_GRADIENT;
  return `radial-gradient(circle at 34% 26%, #ffffff 0%, ${light} 20%, ${mid} 55%, ${edge} 100%)`;
}

export const MAUS_MOTIONS = [
  "arrive",
  "switch",
  "customize",
  "alert",
  "thinking",
  "working",
  "launch",
  "success",
  "celebrate",
  "blink",
  "surprise",
  "failure",
] as const;

export type MausMotion = "none" | (typeof MAUS_MOTIONS)[number];

interface LegacyStates {
  [state: string]: MausState;
}

const LEGACY_STATES: LegacyStates = {
  deadpan: "idle",
  friendly: "happy",
  focused: "working",
  thinking: "thinking",
  excited: "excited",
  sleepy: "drowsy",
  surprised: "surprised",
  skeptical: "suspicious",
  worried: "scared",
  mischievous: "playful",
};

const KNOWN_STATES = new Set<string>(MAUS_STATES);

export function normalizeState(value: string | null | undefined): MausState | null {
  if (!value) return null;
  if (KNOWN_STATES.has(value)) return value as MausState;
  return LEGACY_STATES[value] ?? null;
}

export const PICKABLE_STATES: MausState[] = [
  "idle",
  "happy",
  "curious",
  "drowsy",
  "working",
  "thinking",
  "listening",
  "sleeping",
  "suspicious",
  "proud",
];

type MascotMessage = {
  kind: string;
  tool?: { ok?: boolean };
};

export type MascotBotProfile = {
  name: string;
  title?: string;
  description?: string;
  mascotExpression?: string | null;
  busy?: boolean;
  unread?: boolean;
  tasks?: Array<{ unread?: boolean; routineRunId?: string }> | null;
  messages?: MascotMessage[];
};

/**
 * 胡扯AI 定制：助手头像的识别度增强。
 *
 * 没写标题/描述的助手，光靠上面的关键词表只能全部落回 idle——一排头像表情一模一样，
 * 又只剩颜色能区分。这里按助手的稳定身份派生一个固定「常态表情」，当作这个助手天生的
 * 性格底色：名字不变就永远长这样，跨会话稳定。
 *
 * 池子只放非负面表情（不含 angry/scared/sad/confused），默认头像不该一上来就像在生气。
 * 取 8 个而不是更少，是因为池子越小越容易撞车：实测当前四个助手上，6 个候选会两两撞成
 * 两个表情，8 个候选才是四张脸各不相同。
 */
const MASCOT_RESTING_STATES: MausState[] = [
  "idle",
  "curious",
  "happy",
  "playful",
  "proud",
  "listening",
  "thinking",
  "excited",
];

export function mascotFallbackState(seed: string): MausState {
  return MASCOT_RESTING_STATES[mascotHash(seed) % MASCOT_RESTING_STATES.length];
}

export function stateForBot(bot: MascotBotProfile): MausState {
  const pinned = normalizeState(bot.mascotExpression);
  if (pinned) return pinned;

  const last = lastNonReceipt(bot.messages);

  if (last?.kind === "activity" && last.tool?.ok === false) return "alerting";
  if (bot.busy) return "working";
  if (botShowsUnread(bot)) return "notifying";
  if (last?.kind === "options") return "curious";

  const profile = `${bot.name} ${bot.title ?? ""} ${bot.description ?? ""}`.toLowerCase();
  const matches = (words: RegExp) => words.test(profile);

  if (matches(/\b(code|coding|developer|development|engineer|engineering|build|debug|program|software)\b/)) {
    return "working";
  }
  if (matches(/\b(research|researcher|search|investigate|strategy|strategist|study|learn|knowledge)\b/)) {
    return "searching";
  }
  if (matches(/\b(marketing|growth|launch|campaign|social|sales|outreach|brand)\b/)) {
    return "excited";
  }
  if (matches(/\b(overnight|night|background|async|queue|batch|long-running)\b/)) {
    return "drowsy";
  }
  if (matches(/\b(monitor|monitoring|incident|alert|watch|status|uptime)\b/)) {
    return "radar";
  }
  if (matches(/\b(review|reviewer|audit|critic|critique|quality|qa|test|legal)\b/)) {
    return "suspicious";
  }
  if (matches(/\b(security|secure|compliance|risk|privacy|finance|financial)\b/)) {
    return "scared";
  }
  if (matches(/\b(design|designer|creative|brainstorm|art|illustration|music|story)\b/)) {
    return "playful";
  }
  if (matches(/\b(support|help|success|onboarding|coach|teacher|guide|welcome)\b/)) {
    return "happy";
  }

  // 关键词没命中：不再一律 idle，按名字派生一个稳定表情，让助手之间看得出差别。
  return mascotFallbackState(profile);
}

/**
 * 胡扯AI 定制：身体叠加纹理——在颜色之外的第二识别维度。所有助手保持同一 H 身形，
 * 只靠颜色区分时一眼看过去全是同形状的色块；叠加一层由助手稳定属性派生的
 * 纹理后，即使颜色相近也能被快速区分。
 */
export const MASCOT_TEXTURES = [
  "dots",
  "stripes",
  "columns",
  "grid",
  "crosshatch",
  "checks",
  "waves",
  "scales",
] as const;
export type MascotTexture = (typeof MASCOT_TEXTURES)[number];

/**
 * 胡扯AI 定制：FNV-1a + fmix32。
 * 先用它而不是 `hash*31` 那种多项式：多项式对短 ASCII 名字的低位分布很歪，
 * 四个助手取模 4 会挤到同两个桶里（实测 Pearl/Taffy 都落 stripes、Sunny/MausBot 都落 crosshatch），
 * 等于白加一层纹理。fmix32 把输入位摊平后再取模，才有真正的分散度。
 */
function mascotHash(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 2246822507);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 3266489909);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** 按助手的稳定属性派生一个固定纹理，同名的助手纹理一致，跨会话稳定。 */
export function mascotTextureFor(name: string | undefined, color: MausColor): MascotTexture {
  return MASCOT_TEXTURES[mascotHash(`${name ?? ""}:${color}`) % MASCOT_TEXTURES.length];
}

/**
 * 胡扯AI 定制：第三个识别维度——配件（形状差异）。
 *
 * 纹理和表情解决的是「同一副 H 骨架怎么区分」，但两者都要凑近看：纹理靠明暗、表情靠眉眼。
 * 配件改的是**外轮廓**——帽檐、耳罩、镜框会直接顶出身体边界，缩到 20px 也还是一眼能认出
 * 「那个戴帽子的」。所以这一维和纹理/表情是互补的，不是重复的。
 *
 * 顺序有意义：`none` 放第一位，取模天然有 1/7 的概率是「不戴东西」，避免每个助手都挂满零碎。
 */
export const MASCOT_ACCESSORIES = [
  "none",
  "cap",
  "crown",
  "glasses",
  "bowtie",
  "headphones",
  "antenna",
] as const;
export type MascotAccessory = (typeof MASCOT_ACCESSORIES)[number];

/**
 * 头顶件（帽/王冠/耳机/天线）要横跨整个头，比脸宽出四成左右。
 * 身体给脸留的余量（`maxFaceZoom`）不到这个值时，这个宽度装不下：帽檐会探出轮廓，而配件墨色
 * 和五官同色（浅底上就是白），探出去的那截白对白直接消失 —— 看起来就是「帽子被削掉半边」。
 * 所以这类身体退到贴脸件（眼镜/领结），它们本来就落在脸内，不依赖头的宽度。
 */
export const HEAD_ACCESSORY_MIN_HEADROOM = 1.2;

const HEAD_ACCESSORIES: ReadonlySet<string> = new Set(["cap", "crown", "headphones", "antenna"]);
const FACE_ACCESSORIES = ["none", "glasses", "bowtie"] as const;

/**
 * 配件和纹理都从「名字+颜色」派生，但必须用不同的盐：
 * 同一个 seed 取模会得到完全相同的桶序，导致纹理和配件永远同号（第 i 种纹理永远配第 i 种帽子），
 * 两个维度就退化成一个。加后缀把两条序列打散。
 *
 * `:style` 这个盐是实测挑的：换别的后缀，当前四个助手会两两撞车（`:accessory` → 3 种、
 * `:outfit` → 2 种）；`:style` 下是 glasses / headphones / cap / bowtie，四只全不同。
 *
 * `headroom` 是穿这件身体的助手能用的脸部余量（见 HEAD_ACCESSORY_MIN_HEADROOM）。不传视为
 * 余量充足，保持老行为。
 */
export function mascotAccessoryFor(
  name: string | undefined,
  color: MausColor,
  headroom = Number.POSITIVE_INFINITY
): MascotAccessory {
  const seed = mascotHash(`${name ?? ""}:${color}:style`);
  const picked = MASCOT_ACCESSORIES[seed % MASCOT_ACCESSORIES.length];
  if (headroom >= HEAD_ACCESSORY_MIN_HEADROOM || !HEAD_ACCESSORIES.has(picked)) return picked;
  // 取高位另开一条序列：低位已经被上面的取模用掉了，直接复用它会让所有被降级的助手撞成同一件。
  // 位移 8 是实测挑的 —— 1–24 里只有 7/8/10/12–15/17 能让当前四个助手仍拿到四件不同配件，
  // 取其中最小的 8。改这个数等于重新洗一遍「谁戴什么」，别随手动。
  return FACE_ACCESSORIES[(seed >>> 8) % FACE_ACCESSORIES.length];
}
