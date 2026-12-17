import { templates, type Template } from './geo/heightmap.js';
import { biomes, type Climate } from './geo/types.js';
export { templates, type Template, biomes, type Climate };
export { defaultClimate } from './geo/types.js';

export const cellCounts = [10000, 20000, 40000] as const;
export type TerrainParams = {
  version: 2;
  seed: number;
  cells: (typeof cellCounts)[number];
  template: Template;
  sea: number;
  north: number;
  south: number;
};
export type TerrainBase = TerrainParams & { kind: 'terrain'; hash: string; tiles?: never };
export const edits = ['Raise', 'Lower', 'Land', 'Water', 'Biome', 'Clear biome'] as const;
/** A region edit over cells, replayed in order over the base heights. */
export type Edit = { tool: (typeof edits)[number]; cells: number[]; biome?: number };
export const editLimit = 16384;

const integer = (n: unknown, min: number, max: number): n is number =>
  Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function isTerrain(v: unknown): v is TerrainBase {
  const b = v as TerrainBase;
  return (
    b?.kind === 'terrain' &&
    b.version === 2 &&
    Object.keys(b).length === 9 &&
    hash(b.hash) &&
    templates.includes(b.template) &&
    cellCounts.includes(b.cells) &&
    integer(b.seed, 0, 2147483647) &&
    integer(b.sea, 1, 99) &&
    integer(b.north, -90, 90) &&
    integer(b.south, -90, b.north - 10)
  );
}
export function isClimate(v: unknown): v is Climate {
  const c = v as Climate;
  return !!c && Object.keys(c).length === 2 && integer(c.temperature, -40, 40) && integer(c.humidity, -100, 100);
}
export function isEdit(v: unknown): v is Edit {
  const e = v as Edit;
  return (
    !!e &&
    edits.includes(e.tool) &&
    Object.keys(e).length === (e.tool === 'Biome' ? 3 : 2) &&
    (e.tool !== 'Biome' || integer(e.biome, 0, biomes.length - 1)) &&
    Array.isArray(e.cells) &&
    e.cells.length > 0 &&
    e.cells.length <= 4096 &&
    e.cells.every((c) => integer(c, 0, 39999))
  );
}

// Terrain v1 was removed. Its data still validates so old map documents stay editable; the UI ignores it
// and generating a new world replaces it.
export function isLegacyTerrain(v: unknown) {
  const b = v as { kind?: unknown; version?: unknown; hash?: unknown };
  return b?.kind === 'terrain' && b.version === 1 && hash(b.hash) && Object.keys(b).length === 11;
}
export function isLegacyMapValue(key: string, v: unknown) {
  const o = v as Record<string, unknown>;
  if (key === 'checkpoint') return !!o && hash(o.hash) && hash(o.digest) && integer(o.count, 1, editLimit);
  if (key === 'climate') return !!o && Object.keys(o).length === 3 && integer(o.temperature, -40, 40) && integer(o.humidity, -100, 100) && typeof o.wind === 'string';
  return false;
}
export function isLegacyStroke(v: unknown) {
  const s = v as { tool?: unknown; radius?: unknown; biome?: unknown; points?: unknown };
  return !!s && typeof s.tool === 'string' && integer(s.radius, 1, 64) && integer(s.biome, 0, 255)
    && Array.isArray(s.points) && s.points.length <= 1024 && s.points.every((p) => integer(p, 0, 2097151));
}
