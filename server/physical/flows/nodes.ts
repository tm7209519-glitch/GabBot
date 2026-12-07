// Reading the screen tree far enough to press a control by its text.
//
// A chat list changes every day, so its rows cannot be learned coordinates — they are found at run time from the dump.
// This parser is deliberately small: uiautomator writes one element per line-ish tag, and the attributes below are the
// four this project uses. A node with no bounds is kept with an empty box, because "the text is there" is still true.
export type Node = {
  text: string;
  desc: string;
  /** `left,top,right,bottom` as uiautomator prints it. */
  bounds: [number, number, number, number] | null;
  cls: string;
};

const ATTR = (tag: string, name: string): string => {
  const found = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return found ? decode(found[1]!) : "";
};

const decode = (value: string): string =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

function parseBounds(value: string): [number, number, number, number] | null {
  const found = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(value);
  if (!found) return null;
  return [Number(found[1]), Number(found[2]), Number(found[3]), Number(found[4])];
}

/** Every node that says something, in the order the dump printed them. */
export function parseNodes(xml: string): Node[] {
  const nodes: Node[] = [];
  const tags = xml.match(/<node\b[^>]*>/g) ?? [];
  for (const tag of tags) {
    const text = ATTR(tag, "text");
    const desc = ATTR(tag, "content-desc");
    if (!text && !desc) continue;
    nodes.push({ text, desc, bounds: parseBounds(ATTR(tag, "bounds")), cls: ATTR(tag, "class") });
  }
  return nodes;
}

export type NodeMatch = {
  text?: string;
  desc?: string;
  /** Match anywhere inside the text rather than the whole of it. */
  contains?: boolean;
  /** Which match, from 0. */
  index?: number;
};

const same = (value: string, want: string, contains: boolean): boolean =>
  contains ? value.toLowerCase().includes(want.toLowerCase()) : value.trim() === want.trim();

/** Exported for a step that compares a node's words without needing the rest of the matcher. */
export const sameText = same;

/** The match a tap should press, or undefined when the screen does not carry it. */
export function findNode(nodes: readonly Node[], match: NodeMatch): Node | undefined {
  const hits = nodes.filter((node) =>
    (match.text === undefined || same(node.text, match.text, match.contains === true)) &&
    (match.desc === undefined || same(node.desc, match.desc, match.contains === true)),
  );
  return hits[match.index ?? 0];
}

/** The centre of a node's box, or undefined when the dump printed none (an element that cannot be tapped). */
export function nodeCenter(node: Node): [number, number] | undefined {
  if (!node.bounds) return undefined;
  const [left, top, right, bottom] = node.bounds;
  if (right <= left || bottom <= top) return undefined;
  return [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
}
