import { byLanguage } from "./language.ts";

const NAMES = [
  "Scout", "Pixel", "Atlas", "Nova", "Juno", "Koda", "Miso", "Mochi",
  "Biscuit", "Pepper", "Clover", "Ember", "Willow", "Comet", "Orbit", "Echo",
  "Indigo", "Sage", "Zephyr", "Poppy", "Maple", "Cosmo", "Luna", "Otto",
  "Ivy", "Finch", "Wren", "Basil", "Hazel", "Nimbus", "Onyx", "Pearl",
  "Quill", "Rocket", "Sunny", "Tango", "Vega", "Waffle", "Ziggy", "Noodle",
  "Pickle", "Churro", "Panko", "Dumpling", "Pesto", "Olive", "Cocoa", "Taffy",
  "Bramble", "Fig", "Juniper", "Moss", "Pebble", "Rio", "Skye", "Tuli",
  "Ursa", "Yuki", "Zuko", "Momo", "Kiwi", "Plum", "Sprout", "Turnip",
];

/** 胡扯AI 定制：中文名池。英文名池直译过来是「侦察兵」「火箭」，中文界面上读着别扭，所以中文另起一池，
 * 沿用英文池的调子（食物 + 自然 + 星象 + 颜色），两字为主。简体与繁体各一份：简体字出现在繁體界面上
 * 是肉眼可见的错，而这个项目本来就为 zh-tw 单独维护了一份文案（见 initial-greeting.ts）。 */
const NAMES_ZH = [
  "小满", "小七", "阿墨", "阿禾", "汤圆", "年糕", "麦芽", "山楂",
  "栗子", "柚子", "橘子", "芋圆", "青梅", "蜜桃", "白桃", "抹茶",
  "焦糖", "可可", "布丁", "曲奇", "拿铁", "海盐", "奶盖", "云舒",
  "晚风", "青柠", "竹青", "松果", "溪云", "山茶", "白露", "拾光",
  "知秋", "朝颜", "晚舟", "小鹿", "松鼠", "星野", "月芽", "苔生",
];

/** 上述 40 个名的繁体写法，一字对一字，顺序与 NAMES_ZH 保持一致。 */
const NAMES_ZH_TW = [
  "小滿", "小七", "阿墨", "阿禾", "湯圓", "年糕", "麥芽", "山楂",
  "栗子", "柚子", "橘子", "芋圓", "青梅", "蜜桃", "白桃", "抹茶",
  "焦糖", "可可", "布丁", "曲奇", "拿鐵", "海鹽", "奶蓋", "雲舒",
  "晚風", "青檸", "竹青", "松果", "溪雲", "山茶", "白露", "拾光",
  "知秋", "朝顏", "晚舟", "小鹿", "松鼠", "星野", "月芽", "苔生",
];

const POOLS: { en: readonly string[] } & Record<string, readonly string[]> = {
  en: NAMES,
  zh: NAMES_ZH,
  "zh-tw": NAMES_ZH_TW,
};

/** 胡扯AI 定制：按界面语言选名池，语言别名交给 byLanguage（zh-hant / zh-hk / zh-mo 都会落到 zh-tw）。
 * 语言缺席或不是中文时落回英文池，与改动前一致。 */
export function namesFor(language?: string): readonly string[] {
  return byLanguage(POOLS, language);
}

export function pickBotName(taken: Iterable<string>, language?: string): string {
  const pool = namesFor(language);
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  const free = pool.filter((n) => !used.has(n.toLowerCase()));
  if (free.length > 0) return free[Math.floor(Math.random() * free.length)];
  const base = pool[Math.floor(Math.random() * pool.length)]!;
  for (let i = 2; ; i++) {
    if (!used.has(`${base.toLowerCase()} ${i}`)) return `${base} ${i}`;
  }
}

/** 胡扯AI 定制：每个池子的名字都要登记。setup-suggestions 用它区分「名字是用户自己起的」还是「系统发的」，
 * 漏登记一个池子，那个语言的助手名就会被当成用户输入混进 setup 提示词里。 */
const PICKED = new Set(Object.values(POOLS).flat().map((name) => name.toLowerCase()));

/** A name pickBotName could have given ("Pesto", "Pesto 2"): New bot sends one from /api/bot-defaults' suggestedName. */
export function isPickedBotName(name: string): boolean {
  return PICKED.has(name.trim().toLowerCase().replace(/ \d+$/, ""));
}
