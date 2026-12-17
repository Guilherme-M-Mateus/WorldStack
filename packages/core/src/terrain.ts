export const templates = ['Continent', 'Archipelago', 'Island chain', 'Supercontinent', 'Sketch'] as const;
export type TerrainParams = {
  version: 1;
  seed: number;
  width: number;
  template: (typeof templates)[number];
  roughness: number;
  sea: number;
  erosion: boolean;
  north: number;
  south: number;
};
export type TerrainBase = TerrainParams & { kind: 'terrain'; hash: string; tiles?: never };
export const winds = ['Latitude bands', 'Eastward', 'Westward'] as const;
export type Climate = { temperature: number; humidity: number; wind: (typeof winds)[number] };
export const defaultClimate: Climate = { temperature: 0, humidity: 0, wind: 'Latitude bands' };
export const brushes = ['Raise', 'Lower', 'Smooth', 'Flatten', 'Roughen', 'Biome', 'Clear biome'] as const;
export type Stroke = { tool: (typeof brushes)[number]; radius: number; biome: number; points: number[] };
export type Biome = { name: string; color: string; minTemp: number; minRain: number };
export const biomes: Biome[] = [
  ['Glacier', '#e4eff0'],
  ['Alpine', '#94918a'],
  ['Beach', '#e4ce96'],
  ['Wetland', '#659a85'],
  ['Rainforest', '#285d45', 20, 1600],
  ['Savanna', '#b4b363', 20, 550],
  ['Hot desert', '#d9b27b', 20, 0],
  ['Temperate forest', '#527f52', 7, 850],
  ['Grassland', '#a5b66e', 7, 300],
  ['Steppe', '#c6b484', 7, 0],
  ['Taiga', '#477064', -6, 400],
  ['Tundra', '#a8ada0'],
].map(([name, color, minTemp = -100, minRain = 0]) => ({
  name: String(name),
  color: String(color),
  minTemp: Number(minTemp),
  minRain: Number(minRain),
}));

const integer = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
export function isTerrain(v: unknown): v is TerrainBase {
  const b = v as TerrainBase;
  return (
    b?.kind === 'terrain' &&
    b.version === 1 &&
    Object.keys(b).length === 11 &&
    typeof b.hash === 'string' &&
    /^[a-f0-9]{64}$/.test(b.hash) &&
    templates.includes(b.template) &&
    [512, 1024, 2048].includes(b.width) &&
    integer(b.seed, 0, 2147483647) &&
    integer(b.roughness, 0, 100) &&
    integer(b.sea, 1, 99) &&
    typeof b.erosion === 'boolean' &&
    integer(b.north, -90, 90) &&
    integer(b.south, -90, b.north)
  );
}
export function isClimate(v: unknown): v is Climate {
  const c = v as Climate;
  return (
    !!c &&
    Object.keys(c).length === 3 &&
    integer(c.temperature, -40, 40) &&
    integer(c.humidity, -100, 100) &&
    winds.includes(c.wind)
  );
}
export function isBiomes(v: unknown): v is Biome[] {
  return (
    Array.isArray(v) &&
    v.length === biomes.length &&
    v.every(
      (b, i) =>
        b &&
        Object.keys(b).length === 4 &&
        typeof b.name === 'string' &&
        b.name.trim() &&
        b.name.length <= 40 &&
        typeof b.color === 'string' &&
        /^#[a-f0-9]{6}$/i.test(b.color) &&
        integer(b.minTemp, -100, 60) &&
        integer(b.minRain, 0, 10000) &&
        (i !== v.length - 1 || (b.minTemp === -100 && b.minRain === 0)),
    )
  );
}
export function isStroke(v: unknown): v is Stroke {
  const s = v as Stroke;
  return (
    !!s &&
    Object.keys(s).length === 4 &&
    brushes.includes(s.tool) &&
    integer(s.radius, 1, 64) &&
    integer(s.biome, 0, biomes.length - 1) &&
    Array.isArray(s.points) &&
    s.points.length > 0 &&
    s.points.length <= 1024 &&
    s.points.every((p) => integer(p, 0, 2097151))
  );
}

export type Checkpoint = { hash: string; count: number; digest: string };
export const strokeLimit = 16384;
export function isCheckpoint(v: unknown): v is Checkpoint {
  const c = v as Checkpoint;
  return (
    !!c &&
    Object.keys(c).length === 3 &&
    integer(c.count, 1, strokeLimit) &&
    [c.hash, c.digest].every((x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))
  );
}
// A concurrent insert can change the prefix in Yjs order. Check it before
// skipping any operations, even when the log still has the expected length.
export async function strokeDigest(hash: string, ops: Stroke[]) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([hash, ops.map((s) => [s.tool, s.radius, s.biome, s.points])]),
  );
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (v) => v.toString(16).padStart(2, '0')).join('');
}
