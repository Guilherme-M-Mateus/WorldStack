// Shared shapes for the terrain v2 pipeline. Approach follows Azgaar's
// Fantasy-Map-Generator (MIT, see NOTICE) plus physical-geography rules
// (docs/superpowers/specs/2026-12-17-terrain-v2-design.md).

/** Map canvas in world units. Leaflet and the SVG overlay use the same space. */
export const W = 2048;
export const H = 1024;

export type Grid = {
  n: number;
  /** Cell centres. */
  x: Float64Array;
  y: Float64Array;
  /** Neighbours of i: adj[start[i] .. start[i + 1]). */
  start: Int32Array;
  adj: Int32Array;
  /** 1 when the cell touches the map edge. */
  border: Uint8Array;
  area: Float64Array;
  /** Voronoi polygon of i (clipped to the canvas): points vx/vy[vstart[i] .. vstart[i + 1]), positive shoelace area (clockwise on screen). Shared corners are bit-identical between neighbours. */
  vstart: Int32Array;
  vx: Float64Array;
  vy: Float64Array;
  /** Typical distance between neighbouring centres. */
  spacing: number;
};

/** Seeded per-map layout of tectonic plates, recomputed from the seed (never stored). */
export type Plates = {
  plate: Int32Array;
  /** 0 none, 1 volcanic region (arc, hotspot, rift), 2 active volcano site. */
  volcanic: Uint8Array;
  /** Signed convergence at plate boundaries (>0 converging), 0 inside plates. */
  boundary: Float32Array;
};

export type Lake = { cells: number[]; level: number; outlet: number; salty: boolean; dry: boolean };
export type River = { cells: number[]; order: number; mouth: number };

/** icon: sprite id, set on hand-placed landmarks; generated ones draw by kind. */
export type Landmark = { cell: number; kind: LandmarkKind | 'Landmark'; name: string; text: string; icon?: string };
export const landmarkKinds = [
  'Volcano', 'Crater lake', 'Waterfall', 'Canyon', 'Geyser field', 'Hot spring', 'Sinkhole',
  'Giant tree', 'Natural arch', 'Fjord', 'Salt flat', 'Oasis', 'Atoll',
] as const;
export type LandmarkKind = (typeof landmarkKinds)[number];

/** Decoration icon placed at x, y (bottom-centre anchor), size in world units. */
export type Icon = { x: number; y: number; size: number; id: string };

export type Climate = { temperature: number; humidity: number };

/** Sprite ids in the UI's world-art sheets (kenney.svg, drawn.svg). */
export const sprites = [
  'd-hill', 'd-hills', 'd-treeDead', 'd-treeJungle', 'd-treeBirch', 'd-treeMangrove', 'd-reeds', 'd-grass', 'd-dunes',
  'd-glacier', 'd-waterfall', 'd-geyser', 'd-arch', 'd-oasis', 'd-giantTree', 'd-sinkhole', 'd-saltFlat', 'd-canyon',
  'd-craterLake', 'd-hotSpring', 'k-castle', 'k-tower', 'k-towerWatch', 'k-castleWide', 'k-tent', 'k-pineThin',
  'k-pineSkinny', 'k-pineSkinny2', 'k-treeRound', 'k-houses', 'k-house', 'k-houseChimney', 'k-houseTall', 'k-houseViking',
  'k-tipi', 'k-church', 'k-mill', 'k-pines', 'k-graveyard', 'k-ruinsBlocks', 'k-pine', 'k-pineTall', 'k-bush', 'k-mesa',
  'k-rocks', 'k-peaks', 'k-volcano', 'k-pyramid', 'k-mine', 'k-rocksA', 'k-rocksB', 'k-cactus', 'k-poplars', 'k-palm',
  'k-palmLarge', 'k-watchtower', 'k-lighthouse', 'k-cactusLarge', 'k-skull', 'k-stones', 'k-well', 'k-waves', 'k-castleBig',
] as const;
export const textures = ['grass', 'forest', 'sand', 'dunes', 'rock', 'snow', 'dry', 'mud'] as const;

/** A new biome. It takes land cells whose built-in biome is in `replaces` (any, if empty) and whose
 * annual mean °C, precipitation mm and elevation m fall inside the given ranges. Later entries win. */
export type CustomBiome = BiomeDef & {
  temp?: [number, number]; rain?: [number, number]; height?: [number, number]; replaces?: number[];
};
/** How a map's world looks and behaves beyond geography: a plane of existence, or the default Material one. */
export type Plane = {
  name: string;
  /** What the sea and lakes are called and their colour ("Sea", or "Magma sea", "Void"…). */
  sea: string; seaColor: string; lake: string; lakeColor: string; riverColor: string;
  /** Percent of normal: seasonal swing, river count and landmark count. */
  seasons: number; rivers: number; landmarks: number;
  /** Renames or recolours of built-in biomes, by biome id. */
  looks: { biome: number; name?: string; color?: string }[];
  custom: CustomBiome[];
};
export const defaultPlane: Plane = {
  name: 'Material plane', sea: 'Sea', seaColor: '#a9c2c0', lake: 'Lake', lakeColor: '#b9d0cc', riverColor: '#5c8ea0',
  seasons: 100, rivers: 100, landmarks: 100, looks: [], custom: [],
};
export const defaultClimate: Climate = { temperature: 0, humidity: 0 };

export type World = {
  grid: Grid;
  /** Elevation in metres, sea level 0. */
  h: Float32Array;
  plates: Plates;
  /** 0 land, 1 ocean, 2 lake. */
  water: Uint8Array;
  /** Cells from the coast: 1, 2, … on land, -1, -2, … in water. */
  coast: Int8Array;
  /** Latitude in degrees, north positive. */
  lat: Float32Array;
  /** Annual mean °C and seasonal half-range °C. */
  temp: Float32Array;
  amp: Float32Array;
  /** Annual precipitation mm. */
  prec: Float32Array;
  /** Downstream cell, -1 at sea or a closed lake. */
  to: Int32Array;
  /** Discharge m³/s. */
  q: Float32Array;
  rivers: River[];
  /** River index per cell, -1 none. */
  river: Int32Array;
  lakes: Lake[];
  /** Lake index per cell, -1 none. */
  lake: Int32Array;
  /** Biome id per land cell (index into `biomes`), 255 in water. */
  biome: Uint8Array;
  /** 0 plain, 1 hill, 2 mountain (Kapos classes). */
  relief: Uint8Array;
  /** Stats 1–10. */
  fertility: Uint8Array;
  fauna: Uint8Array;
  humidity: Uint8Array;
  rainfall: Uint8Array;
  landmarks: Landmark[];
  icons: Icon[];
  kmPerUnit: number;
  /** Biomes as this map shows them: built-ins with the plane's looks, then its custom biomes (ids from biomes.length). */
  table: BiomeDef[];
  plane: Plane;
};

export type Texture = (typeof textures)[number];
/** icons: weighted pool of sprite ids (k-* Kenney, d-* drawn); density: icons per cell on average. */
export type BiomeDef = { name: string; color: string; texture: Texture; density: number; icons: [string, number][] };

export const biomes: BiomeDef[] = [
  { name: 'Glacier', color: '#eef3f4', texture: 'snow', density: 0.08, icons: [['d-glacier', 1]] },
  { name: 'Polar desert', color: '#dedfd8', texture: 'snow', density: 0.02, icons: [['k-rocksB', 1]] },
  { name: 'Tundra', color: '#b3b49b', texture: 'dry', density: 0.15, icons: [['d-grass', 3], ['k-rocksB', 1]] },
  { name: 'Alpine', color: '#a9a497', texture: 'rock', density: 0.1, icons: [['k-rocksB', 1], ['d-grass', 1]] },
  { name: 'Boreal forest', color: '#5b7556', texture: 'forest', density: 3, icons: [['k-pine', 4], ['k-pines', 2], ['k-pineTall', 2], ['d-treeBirch', 1]] },
  { name: 'Temperate coniferous forest', color: '#4f7558', texture: 'forest', density: 2.8, icons: [['k-pineTall', 3], ['k-pineThin', 2], ['k-pine', 2]] },
  { name: 'Temperate deciduous forest', color: '#6b9150', texture: 'forest', density: 2.6, icons: [['k-treeRound', 5], ['k-poplars', 2], ['k-pine', 1]] },
  { name: 'Temperate rainforest', color: '#3f7451', texture: 'forest', density: 3.2, icons: [['k-pineTall', 3], ['k-treeRound', 3], ['d-giantTree', 0.1]] },
  { name: 'Mediterranean scrub', color: '#a8a463', texture: 'dry', density: 0.9, icons: [['k-bush', 4], ['k-treeRound', 1], ['k-poplars', 1]] },
  { name: 'Grassland', color: '#b1bd72', texture: 'grass', density: 0.25, icons: [['d-grass', 5], ['k-bush', 1]] },
  { name: 'Steppe', color: '#c6b886', texture: 'dry', density: 0.2, icons: [['d-grass', 4], ['k-bush', 1]] },
  { name: 'Cold desert', color: '#cbbb98', texture: 'dry', density: 0.12, icons: [['k-rocksB', 2], ['k-bush', 1]] },
  { name: 'Hot desert', color: '#e2cc94', texture: 'dunes', density: 0.15, icons: [['k-cactus', 2], ['k-cactusLarge', 1], ['d-dunes', 2], ['d-treeDead', 0.5]] },
  { name: 'Dunes', color: '#ebd5a0', texture: 'dunes', density: 0.35, icons: [['d-dunes', 1]] },
  { name: 'Savanna', color: '#c8bb64', texture: 'grass', density: 0.35, icons: [['d-grass', 5], ['k-treeRound', 1], ['k-bush', 1]] },
  { name: 'Tropical dry forest', color: '#93a04f', texture: 'forest', density: 2, icons: [['d-treeJungle', 2], ['k-treeRound', 2], ['k-palm', 1]] },
  { name: 'Tropical rainforest', color: '#3c7f45', texture: 'forest', density: 3.4, icons: [['d-treeJungle', 5], ['k-palmLarge', 1], ['k-palm', 1]] },
  { name: 'Cloud forest', color: '#4a7f68', texture: 'forest', density: 3, icons: [['d-treeJungle', 3], ['k-pineTall', 1]] },
  { name: 'Mangrove', color: '#5a8060', texture: 'mud', density: 2, icons: [['d-treeMangrove', 1]] },
  { name: 'Wetland', color: '#789a74', texture: 'mud', density: 0.6, icons: [['d-reeds', 3], ['d-treeDead', 0.3]] },
  { name: 'Bog', color: '#86866a', texture: 'mud', density: 0.4, icons: [['d-reeds', 2], ['d-grass', 2], ['k-pineThin', 1]] },
  { name: 'Beach', color: '#ecdfb4', texture: 'sand', density: 0, icons: [] },
  { name: 'Rocky coast', color: '#a29d91', texture: 'rock', density: 0.1, icons: [['k-rocksB', 1]] },
  { name: 'Salt flat', color: '#ece8dc', texture: 'sand', density: 0, icons: [] },
];
export const biomeId = (name: string) => {
  const i = biomes.findIndex((b) => b.name === name);
  if (i < 0) throw Error('Unknown biome ' + name);
  return i;
};

/** mulberry32: small seeded PRNG, identical on every engine (integer math only). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
