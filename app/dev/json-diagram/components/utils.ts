import { jsObjectToJson } from "@/common/jsonLike";

/**
 * Turns a JSON value into cards and edges laid out left to right, in the style
 * of JSON Crack: every object (and every array item) is a card whose rows are
 * its primitive fields; a nested object or array is a summary row
 * ("{2 keys}", "[3 items]") with an edge to its child card(s).
 */

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export type ValueKind = "string" | "number" | "boolean" | "null" | "object" | "array";

export interface Row {
  /** Stable id (JSON path of the value), used for collapse state. */
  id: string;
  key?: string;
  text: string;
  kind: ValueKind;
  /** Hex color shown as a swatch, when the value is a color string. */
  color?: string;
  /** Child cards reached from this row. */
  children: Card[];
  /** How many child cards this row has, collapsed or not. */
  childCount: number;
}

export interface Card {
  id: string;
  title: string;
  /** JSONPath-style location of this card's value. */
  path: string;
  value: Json;
  rows: Row[];
  depth: number;
  colorIndex: number;
}

export interface ParseResult {
  value?: Json;
  error: string;
  lenient: boolean;
}

/** Parse strict JSON, or a JS object literal copied from code as a fallback. */
export function parseInput(text: string): ParseResult {
  if (!text.trim()) return { error: "", lenient: false };
  try {
    return { value: JSON.parse(text) as Json, error: "", lenient: false };
  } catch (e) {
    try {
      return { value: JSON.parse(jsObjectToJson(text)) as Json, error: "", lenient: true };
    } catch {
      return { error: `Invalid JSON: ${(e as Error).message}`, lenient: false };
    }
  }
}

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CSS_COLOR = /^(?:rgba?|hsla?)\(\s*[\d.%\s,/+-]+\)$/i;

export const isColor = (s: string) => HEX_COLOR.test(s.trim()) || CSS_COLOR.test(s.trim());

const kindOf = (v: Json): ValueKind =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : (typeof v as ValueKind);

const IDENT = /^[A-Za-z_$][\w$]*$/;
const childPath = (path: string, key: string | number) =>
  typeof key === "number" ? `${path}[${key}]` : IDENT.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function summary(v: Json): string {
  if (Array.isArray(v)) return `[${plural(v.length, "item")}]`;
  if (v && typeof v === "object") return `{${plural(Object.keys(v).length, "key")}}`;
  return primitiveText(v);
}

export const primitiveText = (v: Json): string => (v === null ? "null" : typeof v === "string" ? v : String(v));

export interface BuildResult {
  root: Card;
  /** Every card that exists in the data, visible or not. */
  total: number;
  /** Ids of every row that has children, with its depth. */
  expandable: { id: string; depth: number }[];
}

/**
 * Build the card tree. Rows whose id is in `collapsed` keep their summary but
 * get no child cards.
 */
export function buildTree(value: Json, rootTitle: string, collapsed: Set<string>): BuildResult {
  let counter = 0;
  let total = 0;
  const expandable: { id: string; depth: number }[] = [];

  const makeCard = (title: string, path: string, v: Json, depth: number, visible: boolean): Card => {
    total++;
    const card: Card = { id: path, title, path, value: v, rows: [], depth, colorIndex: counter++ };
    if (Array.isArray(v)) {
      v.forEach((item, i) => card.rows.push(makeRow(`${i}`, childPath(path, i), item, `${title}[${i}]`, depth, visible)));
    } else if (v && typeof v === "object") {
      for (const [k, item] of Object.entries(v)) card.rows.push(makeRow(k, childPath(path, k), item, k, depth, visible));
    } else {
      card.rows.push(makeRow(undefined, path + "#value", v, title, depth, visible));
    }
    return card;
  };

  const makeRow = (
    key: string | undefined,
    path: string,
    v: Json,
    childTitle: string,
    depth: number,
    visible: boolean
  ): Row => {
    const kind = kindOf(v);
    const row: Row = { id: path, key, text: summary(v), kind, children: [], childCount: 0 };
    if (kind === "string" && isColor(v as string)) row.color = (v as string).trim();
    if (kind !== "object" && kind !== "array") return row;

    const open = visible && !collapsed.has(path);
    const kids: Card[] = [];
    if (kind === "object") {
      if (Object.keys(v as object).length) kids.push(makeCard(childTitle, path, v, depth + 1, open));
    } else {
      (v as Json[]).forEach((item, i) =>
        kids.push(makeCard(`${childTitle}[${i}]`, childPath(path, i), item, depth + 1, open))
      );
    }
    row.childCount = kids.length;
    if (kids.length) expandable.push({ id: path, depth });
    if (open) row.children = kids;
    return row;
  };

  const root = makeCard(rootTitle, "$", value, 0, true);
  return { root, total, expandable };
}

// ---------------------------------------------------------------- layout

export const HEADER_H = 34;
export const ROW_H = 32;
export const PAD_X = 14;
export const COL_GAP = 110;
export const ROW_GAP = 22;
export const MAX_TEXT_W = 320;
export const SWATCH = 14;

export interface PlacedRow {
  row: Row;
  y: number;
  keyText: string;
  valueText: string;
  keyW: number;
}

export interface PlacedCard {
  card: Card;
  x: number;
  y: number;
  w: number;
  h: number;
  titleText: string;
  rows: PlacedRow[];
}

export interface Edge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Layout {
  cards: PlacedCard[];
  edges: Edge[];
  width: number;
  height: number;
}

export type Measure = (text: string, bold?: boolean) => number;

/** Cut text to fit maxW, ending with an ellipsis. */
export function fit(text: string, maxW: number, measure: Measure, bold?: boolean): string {
  const oneLine = text.replace(/\s+/g, " ");
  if (measure(oneLine, bold) <= maxW) return oneLine;
  let lo = 0;
  let hi = oneLine.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(oneLine.slice(0, mid) + "…", bold) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return oneLine.slice(0, lo) + "…";
}

/** Rounded orthogonal connector, as in the screenshot. */
export function edgePath(e: Edge, radius = 10): string {
  const mx = e.x1 + Math.min(COL_GAP / 2, (e.x2 - e.x1) / 2);
  const dy = e.y2 - e.y1;
  if (Math.abs(dy) < 1) return `M${e.x1},${e.y1} H${e.x2}`;
  const r = Math.min(radius, Math.abs(dy) / 2);
  const s = dy > 0 ? 1 : -1;
  return [
    `M${e.x1},${e.y1}`,
    `H${mx - r}`,
    `Q${mx},${e.y1} ${mx},${e.y1 + s * r}`,
    `V${e.y2 - s * r}`,
    `Q${mx},${e.y2} ${mx + r},${e.y2}`,
    `H${e.x2}`,
  ].join(" ");
}

export function layoutTree(root: Card, measure: Measure): Layout {
  const sizes = new Map<Card, PlacedCard>();
  const colWidth: number[] = [];

  // Size every visible card and find the widest card of each column.
  const size = (card: Card) => {
    const titleText = fit(card.title, MAX_TEXT_W, measure, true);
    let w = measure(titleText, true);
    const rows: PlacedRow[] = card.rows.map((row, i) => {
      const keyText = row.key === undefined ? "" : fit(row.key, MAX_TEXT_W / 2, measure) + ": ";
      const keyW = keyText ? measure(keyText) : 0;
      const swatchW = row.color ? SWATCH + 6 : 0;
      const toggleW = row.childCount ? 18 : 0;
      const valueText = fit(row.text, Math.max(60, MAX_TEXT_W - keyW - swatchW), measure);
      w = Math.max(w, keyW + swatchW + measure(valueText) + toggleW);
      return { row, y: HEADER_H + i * ROW_H, keyText, valueText, keyW };
    });
    const placed: PlacedCard = {
      card,
      x: 0,
      y: 0,
      w: Math.ceil(w + PAD_X * 2),
      h: HEADER_H + Math.max(1, rows.length) * ROW_H,
      titleText,
      rows,
    };
    sizes.set(card, placed);
    colWidth[card.depth] = Math.max(colWidth[card.depth] ?? 0, placed.w);
    card.rows.forEach((r) => r.children.forEach(size));
  };
  size(root);

  const colX: number[] = [];
  colWidth.forEach((w, i) => (colX[i] = i === 0 ? 0 : colX[i - 1] + colWidth[i - 1] + COL_GAP));

  const kids = (card: Card) => card.rows.flatMap((r) => r.children);
  const subtreeH = new Map<Card, number>();
  const measureH = (card: Card): number => {
    const ch = kids(card);
    const childrenH = ch.reduce((sum, c) => sum + measureH(c), 0) + Math.max(0, ch.length - 1) * ROW_GAP;
    const h = Math.max(sizes.get(card)!.h, childrenH);
    subtreeH.set(card, h);
    return h;
  };
  const totalH = measureH(root);

  const cards: PlacedCard[] = [];
  const edges: Edge[] = [];
  const place = (card: Card, top: number) => {
    const p = sizes.get(card)!;
    const h = subtreeH.get(card)!;
    p.x = colX[card.depth];
    p.y = top + (h - p.h) / 2;
    cards.push(p);
    const ch = kids(card);
    const childrenH = ch.reduce((sum, c) => sum + subtreeH.get(c)!, 0) + Math.max(0, ch.length - 1) * ROW_GAP;
    let y = top + (h - childrenH) / 2;
    for (const c of ch) {
      place(c, y);
      y += subtreeH.get(c)! + ROW_GAP;
    }
    p.rows.forEach((pr) =>
      pr.row.children.forEach((c) => {
        const cp = sizes.get(c)!;
        edges.push({
          id: `${pr.row.id}->${c.id}`,
          x1: p.x + p.w,
          y1: p.y + pr.y + ROW_H / 2,
          x2: cp.x,
          y2: cp.y + cp.h / 2,
        });
      })
    );
  };
  place(root, 0);

  const width = colX.length ? colX[colX.length - 1] + colWidth[colWidth.length - 1] : 0;
  return { cards, edges, width, height: totalH };
}

// ---------------------------------------------------------------- colors

/** Header colors: [background, title] for light and dark mode. */
const HEADER_HUES = [285, 30, 120, 340, 265, 150, 0, 200, 50, 180];

export function headerColors(index: number, dark: boolean) {
  const hue = HEADER_HUES[index % HEADER_HUES.length];
  return dark
    ? { bg: `hsl(${hue} 30% 26%)`, fg: `hsl(${hue} 70% 80%)` }
    : { bg: `hsl(${hue} 45% 90%)`, fg: `hsl(${hue} 45% 32%)` };
}

export function theme(dark: boolean) {
  return dark
    ? {
        canvas: "#1A222C",
        dot: "#2E3A47",
        card: "#24303F",
        nestedRow: "#1f2a37",
        border: "#3d4d60",
        divider: "#2E3A47",
        edge: "#5b6b80",
        key: "#8A99AF",
        text: "#DEE4EE",
        number: "#f5a524",
        boolean: "#60a5fa",
        null: "#8A99AF",
        selected: "#0071e3",
      }
    : {
        canvas: "#f7f7f8",
        dot: "#d4d4d8",
        card: "#ffffff",
        nestedRow: "#f4f4f5",
        border: "#d4d4d8",
        divider: "#ececef",
        edge: "#a1a1aa",
        key: "#71717a",
        text: "#18181b",
        number: "#e07b00",
        boolean: "#2563eb",
        null: "#a1a1aa",
        selected: "#0071e3",
      };
}

export const SAMPLE = `{
  "fruits": [
    {
      "name": "Apple",
      "color": "#FF0000",
      "details": { "type": "Pome", "season": "Fall" },
      "nutrients": { "calories": 52, "fiber": "2.4g", "vitaminC": "4.6mg" }
    },
    {
      "name": "Banana",
      "color": "#FFFF00",
      "details": { "type": "Berry", "season": "Year-round" },
      "nutrients": { "calories": 89, "fiber": "2.6g", "potassium": "358mg" }
    },
    {
      "name": "Orange",
      "color": "#FFA500",
      "details": { "type": "Citrus", "season": "Winter" },
      "nutrients": { "calories": 47, "fiber": "2.4g", "vitaminC": "53.2mg" }
    }
  ]
}`;
