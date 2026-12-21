import type * as Y from 'yjs';
import { campaignDate } from './calendars.js';
import { getEntry, getFieldValues } from './entity.js';
import { fieldKeys } from './mirror.js';
import { isTimeline, resolver, startOf, visibleEntryIndex } from './time.js';
import { getType } from './types.js';

/** GM-only battle maps (Plan 10). Kept in the world database on one computer, never synced. Coordinates are image pixels. */
export type BattleGrid = { kind: 'square' | 'hex'; size: number; x: number; y: number; feet: number };
export type TokenRef = { kind: 'entity' | 'statblock'; id: string };
export type BattleToken = { id: string; label: string; x: number; y: number; cells: number; color: string; ref?: TokenRef; /** Asset hash; without it a linked entity's image is used. */ image?: string };
export type BattleMap = { id: string; name: string; image: string; tags: string[]; grid: BattleGrid | null; tokens: BattleToken[] };

export const MAX_TOKENS = 500;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasKeys = (v: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((k) => k in v) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const isText = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isNum = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function isBattleGrid(v: unknown): v is BattleGrid {
  return isObj(v) && hasKeys(v, ['kind', 'size', 'x', 'y', 'feet']) && (v.kind === 'square' || v.kind === 'hex')
    && isNum(v.size, 8, 1000) && isNum(v.x, -1000, 1000) && isNum(v.y, -1000, 1000) && isNum(v.feet, 0.1, 1000);
}

export function isBattleToken(v: unknown): v is BattleToken {
  if (!isObj(v) || !hasKeys(v, ['id', 'label', 'x', 'y', 'cells', 'color'], ['ref', 'image'])) return false;
  const ref = v.ref;
  return (v.image === undefined || (typeof v.image === 'string' && /^[a-f0-9]{64}$/.test(v.image)))
    && isText(v.id, 100) && isText(v.label, 100) && isNum(v.x, 0, 100_000) && isNum(v.y, 0, 100_000)
    && Number.isInteger(v.cells) && isNum(v.cells, 1, 6)
    && typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color)
    && (ref === undefined || (isObj(ref) && hasKeys(ref, ['kind', 'id'])
      && (ref.kind === 'entity' || ref.kind === 'statblock') && isText(ref.id, 200)));
}

export function isBattleMap(v: unknown): v is BattleMap {
  if (!isObj(v) || !hasKeys(v, ['id', 'name', 'image', 'tags', 'grid', 'tokens'])) return false;
  const { tags, tokens } = v;
  return isText(v.id, 100) && isText(v.name, 200)
    && typeof v.image === 'string' && /^[a-f0-9]{64}$/.test(v.image)
    && Array.isArray(tags) && tags.length <= 20 && tags.every((t) => isText(t, 40))
    && (v.grid === null || isBattleGrid(v.grid))
    && Array.isArray(tokens) && tokens.length <= MAX_TOKENS && tokens.every(isBattleToken)
    && new Set(tokens.map((t: BattleToken) => t.id)).size === tokens.length;
}

/** The hash of an entity's own image: the first public image field with a value (first of a gallery; timelines use the campaign date, else the latest entry). */
export function entityImage(index: Y.Doc, id: string, doc: Y.Doc): string | undefined {
  const entry = getEntry(index, id);
  if (!entry) return undefined;
  const values = getFieldValues(doc);
  const day = campaignDate(index)?.day;
  const resolve = resolver(index);
  for (const f of fieldKeys(getType(index, entry.typeId)).pub.values()) {
    if (f.kind !== 'image') continue;
    const raw = values[f.id];
    let value = raw;
    if (isTimeline(raw)) {
      const e = raw.timeline;
      const i = day !== undefined ? visibleEntryIndex(e, day, resolve)
        : e.reduce((best, x, k) => (best < 0 || startOf(x, resolve) >= startOf(e[best]!, resolve) ? k : best), -1);
      value = e[i]?.value;
    }
    const hash = (Array.isArray(value) ? value : [value]).find((v): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v));
    if (hash) return hash;
  }
  return undefined;
}

const ROOT3 = Math.sqrt(3);
/** Cells beyond this are not drawn; the grid still snaps. */
export const MAX_GRID_CELLS = 20_000;

function hexCentre(g: BattleGrid, col: number, row: number): [number, number] {
  const r = g.size / ROOT3;
  return [g.x + g.size / 2 + col * g.size + (row & 1 ? g.size / 2 : 0), g.y + r + row * 1.5 * r];
}

/** Moves an image-pixel point to where a token of `cells` cells belongs on the grid. */
export function snap(grid: BattleGrid | null, x: number, y: number, cells = 1): [number, number] {
  if (!grid) return [x, y];
  if (grid.kind === 'square') {
    const s = grid.size;
    const half = cells % 2 ? 0.5 : 0; // odd tokens sit on a cell centre, even tokens on a corner
    const to = (v: number, origin: number) => origin + (Math.round((v - origin) / s - half) + half) * s;
    return [to(x, grid.x), to(y, grid.y)];
  }
  // A point lies within reach of at most two rows; in each row the nearest centre is the nearest column.
  const r = grid.size / ROOT3;
  const first = Math.floor((y - grid.y - r) / (1.5 * r));
  let best: [number, number] = [x, y];
  let distance = Infinity;
  for (const row of [first, first + 1]) {
    const col = Math.round((x - grid.x - grid.size / 2 - (row & 1 ? grid.size / 2 : 0)) / grid.size);
    const centre = hexCentre(grid, col, row);
    const d = (centre[0] - x) ** 2 + (centre[1] - y) ** 2;
    if (d < distance) [distance, best] = [d, centre];
  }
  return best;
}

const n = (v: number) => +v.toFixed(2);

/** SVG path data for the grid over a `width` × `height` image, or '' when there is no grid or it is too dense. */
export function gridPath(grid: BattleGrid | null, width: number, height: number): string {
  if (!grid) return '';
  const s = grid.size;
  if (grid.kind === 'square') {
    if ((width / s) * (height / s) > MAX_GRID_CELLS) return '';
    let d = '';
    for (let x = ((grid.x % s) + s) % s; x <= width; x += s) d += `M${n(x)} 0V${height}`;
    for (let y = ((grid.y % s) + s) % s; y <= height; y += s) d += `M0 ${n(y)}H${width}`;
    return d;
  }
  const r = s / ROOT3;
  const rows = [Math.floor((-grid.y - r) / (1.5 * r)) - 1, Math.ceil((height - grid.y) / (1.5 * r)) + 1];
  const cols = [Math.floor(-grid.x / s) - 1, Math.ceil((width - grid.x) / s) + 1];
  if ((rows[1]! - rows[0]!) * (cols[1]! - cols[0]!) > MAX_GRID_CELLS) return '';
  let d = '';
  for (let row = rows[0]!; row <= rows[1]!; row++) {
    for (let col = cols[0]!; col <= cols[1]!; col++) {
      const [cx, cy] = hexCentre(grid, col, row);
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI / 3) * i - Math.PI / 2; // pointy top
        d += `${i ? 'L' : 'M'}${n(cx + r * Math.cos(angle))} ${n(cy + r * Math.sin(angle))}`;
      }
      d += 'Z';
    }
  }
  return d;
}
