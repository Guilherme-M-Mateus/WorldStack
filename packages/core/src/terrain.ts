import { templates, type Template } from './geo/heightmap.js';
import { biomes, sprites, textures, type Climate, type CustomBiome, type Plane } from './geo/types.js';
export { templates, type Template, biomes, sprites, textures, type Climate, type CustomBiome, type Plane };
export { defaultClimate, defaultPlane } from './geo/types.js';
export { planePresets, type PlanePreset } from './geo/planes.js';

export const cellCounts = [10000, 20000, 40000] as const;
export type TerrainParams = {
  version: 2;
  seed: number;
  cells: (typeof cellCounts)[number];
  template: Template;
  sea: number;
  north: number;
  south: number;
  /** Heightmap knobs, percent of normal; absent on maps made before they existed. */
  shape?: Shape;
};
/** peaks: mountain height 25–300 %; rough: extra ruggedness 0–100; erosion: 0–300 %. */
export type Shape = { peaks: number; rough: number; erosion: number };
export const defaultShape: Shape = { peaks: 100, rough: 0, erosion: 100 };
export type TerrainBase = TerrainParams & { kind: 'terrain'; hash: string; tiles?: never };
export const edits = [
  'Raise', 'Lower', 'Land', 'Water', 'Biome', 'Clear biome',
  'Height', 'Temperature', 'Rainfall', 'River', 'No river', 'Landmark', 'Remove landmark',
] as const;
/** A region edit over cells, replayed in order over the base heights.
 * Height sets metres; Temperature adds °C; Rainfall changes precipitation by value %; River is an
 * ordered source-to-mouth path; No river blocks rivers in its cells; Landmark places one at its single cell. */
export type Edit = {
  tool: (typeof edits)[number]; cells: number[]; biome?: number; value?: number;
  landmark?: { name: string; text: string; icon: string };
};
export const editLimit = 16384;
export const customLimit = 32;

const integer = (n: unknown, min: number, max: number): n is number =>
  Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const text = (v: unknown, max: number, min = 1) => typeof v === 'string' && v.length >= min && v.length <= max;
const color = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const keys = (o: object, allowed: string[], required: string[]) =>
  Object.keys(o).every((k) => allowed.includes(k)) && required.every((k) => k in o);
const range = (v: unknown, min: number, max: number) =>
  Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(x) && x >= min && x <= max) && v[0] <= v[1];
export function isShape(v: unknown): v is Shape {
  const s = v as Shape;
  return !!s && Object.keys(s).length === 3 && integer(s.peaks, 25, 300) && integer(s.rough, 0, 100) && integer(s.erosion, 0, 300);
}
export function isTerrain(v: unknown): v is TerrainBase {
  const b = v as TerrainBase;
  return (
    b?.kind === 'terrain' &&
    b.version === 2 &&
    Object.keys(b).length === (b.shape === undefined ? 9 : 10) &&
    (b.shape === undefined || isShape(b.shape)) &&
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
function isCustomBiome(v: unknown): v is CustomBiome {
  const b = v as CustomBiome;
  return (
    !!b && typeof b === 'object' &&
    keys(b, ['name', 'color', 'texture', 'density', 'icons', 'temp', 'rain', 'height', 'replaces'], ['name', 'color', 'texture', 'density', 'icons']) &&
    text(b.name, 40) && color(b.color) && textures.includes(b.texture) &&
    Number.isFinite(b.density) && b.density >= 0 && b.density <= 5 &&
    Array.isArray(b.icons) && b.icons.length <= 8 &&
    b.icons.every((i) => Array.isArray(i) && i.length === 2 && sprites.includes(i[0] as never) && Number.isFinite(i[1]) && i[1] > 0 && i[1] <= 100) &&
    (b.temp === undefined || range(b.temp, -100, 100)) &&
    (b.rain === undefined || range(b.rain, 0, 20000)) &&
    (b.height === undefined || range(b.height, -11000, 9000)) &&
    (b.replaces === undefined || (Array.isArray(b.replaces) && b.replaces.length <= biomes.length &&
      new Set(b.replaces).size === b.replaces.length && b.replaces.every((r) => integer(r, 0, biomes.length - 1))))
  );
}
export function isPlane(v: unknown): v is Plane {
  const p = v as Plane;
  return (
    !!p && typeof p === 'object' && Object.keys(p).length === 11 &&
    text(p.name, 60) && text(p.sea, 40) && text(p.lake, 40) &&
    color(p.seaColor) && color(p.lakeColor) && color(p.riverColor) &&
    integer(p.seasons, 0, 300) && integer(p.rivers, 0, 400) && integer(p.landmarks, 0, 400) &&
    Array.isArray(p.looks) && p.looks.length <= biomes.length && new Set(p.looks.map((l) => l?.biome)).size === p.looks.length &&
    p.looks.every((l) => !!l && keys(l, ['biome', 'name', 'color'], ['biome']) && integer(l.biome, 0, biomes.length - 1) &&
      (l.name === undefined || text(l.name, 40)) && (l.color === undefined || color(l.color))) &&
    Array.isArray(p.custom) && p.custom.length <= customLimit && p.custom.every(isCustomBiome)
  );
}
const extra: Partial<Record<Edit['tool'], keyof Edit>> = {
  Biome: 'biome', Height: 'value', Temperature: 'value', Rainfall: 'value', Landmark: 'landmark',
};
export function isEdit(v: unknown): v is Edit {
  const e = v as Edit;
  if (!e || !edits.includes(e.tool)) return false;
  const key = extra[e.tool], l = e.landmark;
  return (
    Object.keys(e).length === (key ? 3 : 2) &&
    (!key || key in e) &&
    (e.tool !== 'Biome' || integer(e.biome, 0, biomes.length + customLimit - 1)) &&
    (e.tool !== 'Height' || integer(e.value, -11000, 9000)) &&
    (e.tool !== 'Temperature' || integer(e.value, -60, 60)) &&
    (e.tool !== 'Rainfall' || integer(e.value, -100, 900)) &&
    (e.tool !== 'Landmark' || (!!l && Object.keys(l).length === 3 && text(l.name, 80) && text(l.text, 400, 0) && sprites.includes(l.icon as never))) &&
    Array.isArray(e.cells) &&
    e.cells.length >= (e.tool === 'River' ? 2 : 1) &&
    e.cells.length <= (e.tool === 'Landmark' ? 1 : 4096) &&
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
