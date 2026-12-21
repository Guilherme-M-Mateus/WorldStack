// Shared shapes for the city generator (docs/superpowers/specs/2026-12-18-city-generator-design.md).
// Numbers behind the catalog and plan: docs/city-research.md.

export const eras = ['ancient', 'medieval', 'renaissance', 'industrial'] as const;
export type Era = (typeof eras)[number];

export const economies = ['farming', 'fishing', 'mining', 'crafts', 'trade', 'religion', 'military', 'government', 'learning'] as const;
export type Economy = (typeof economies)[number];

export const layouts = ['auto', 'organic', 'grid', 'radial', 'linear', 'castrum', 'terraced'] as const;
export type Layout = (typeof layouts)[number];

export const materials = ['thatch', 'wattle', 'timber', 'mudbrick', 'brick', 'stone', 'marble'] as const;
export type Material = (typeof materials)[number];
/** House material bias; auto = era × wealth × biome. */
export const styles = ['auto', 'timber', 'stone', 'brick', 'mudbrick'] as const;
export type Style = (typeof styles)[number];

export const tiers = ['thorp', 'hamlet', 'village', 'small town', 'town', 'large town', 'city', 'large city', 'metropolis'] as const;
export type Tier = (typeof tiers)[number];

export const classes = ['destitute', 'poor', 'middling', 'wealthy', 'noble'] as const;
export type WealthClass = (typeof classes)[number];

export const wardKinds = [
  'market', 'craft', 'industry', 'docks', 'temple', 'citadel', 'government',
  'rich', 'middle', 'poor', 'slum', 'park', 'farm', 'cemetery',
] as const;
export type WardKind = (typeof wardKinds)[number];

export const wallKinds = ['none', 'palisade', 'earthwork', 'stone', 'concentric', 'bastion'] as const;
export type WallKind = (typeof wallKinds)[number];
export const portKinds = ['none', 'landing', 'harbour', 'port', 'deepwater', 'naval'] as const;
export type PortKind = (typeof portKinds)[number];

export const categories = [
  'house', 'commerce', 'craft', 'industry', 'food', 'civic', 'religious', 'security', 'military',
  'entertainment', 'health', 'learning', 'port', 'farm', 'utility',
] as const;
export type Category = (typeof categories)[number];

/** One kind of building in the catalog. `support`: people per building (count = pop ÷ support × multipliers);
 * `rule` replaces support for kinds with special scaling (watch stations, temples, markets…). */
export type BuildingKind = {
  key: string;
  name: string;
  /** Era-specific names, e.g. { industrial: 'Police station' }. */
  names?: Partial<Record<Era, string>>;
  category: Category;
  eras: Era[];
  support?: number;
  rule?: string;
  /** No building below this population. */
  min?: number;
  /** Preferred wards, best first. */
  wards: WardKind[];
  /** Footprint m² [min, max] and storeys [min, max]. */
  size: [number, number];
  storeys: [number, number];
  /** Auto-created as an entity (temples, guildhalls, theatres, palaces…). */
  notable?: boolean;
  /** Goods made or sold here (keys of `goods`). */
  goods?: string[];
  /** Count multiplier per economy point above 5 (e.g. { fishing: 0.3 } = ×(1 + 0.3 × (fishing − 5)), never below 0). */
  economy?: Partial<Record<Economy, number>>;
  /** Spread evenly over the urban area (stations, wells) instead of clustering. */
  spread?: boolean;
};

/** Basic values the user enters; everything else is derived by planCity and may be overridden. */
export type CityParams = {
  population: number;
  era: Era;
  wealth: number;
  economy: Record<Economy, number>;
  defense: number;
  layout: Layout;
  style: Style;
  /** Max auto-created building entities. */
  notables: number;
  overrides: CityOverrides;
};

export type Wall = { kind: WallKind; material: Material; height: number; towers: number; gates: number; enclose: number };
export type Port = { kind: PortKind; piers: number; quay: number; shipyards: number; lighthouse: boolean };

/** Everything the generator needs, resolved from params + site. Advanced mode edits these via overrides. */
export type CityPlan = {
  tier: Tier;
  /** Settled area in hectares. */
  area: number;
  /** People per hectare. */
  density: number;
  householdSize: number;
  households: number;
  /** Population shares per class, summing to 1. */
  classes: Record<WealthClass, number>;
  /** Target shares of urban area per ward kind, summing to 1. */
  districts: Partial<Record<WardKind, number>>;
  /** Buildings per catalog key (houses excluded: they fill the remaining lots). */
  counts: Record<string, number>;
  wall: Wall;
  port: Port;
  exports: string[];
  imports: string[];
  /** House material shares, summing to 1. */
  materials: Partial<Record<Material, number>>;
  layout: Exclude<Layout, 'auto'>;
};
export type CityOverrides = Partial<Omit<CityPlan, 'counts'>> & { counts?: Record<string, number> };

/** What the city's surroundings are like: read from a terrain world at the pin, or chosen for image maps. */
export type Site = {
  /** Metres at the centre. */
  elevation: number;
  /** 0 flat, 1 hills, 2 mountain. */
  relief: 0 | 1 | 2;
  /** Degrees 0–35 and the downhill direction in radians (0 = east, π/2 = south on screen). */
  slope: number;
  downhill: number;
  /** Flow direction (radians), width in metres, centre offset −1…1 of the city radius. */
  roads?: { angle: number; kind: 'road' | 'track' }[];
  river?: { angle: number; width: number; offset: number };
  /** Direction to open water (radians) and how far the shore is from the centre (−1…1 of the city radius). */
  coast?: { angle: number; offset: number; kind: 'sea' | 'lake' };
  /** Built-in biome name (geo `biomes`), for materials, trees and fields. */
  biome: string;
  /** Annual mean °C, precipitation mm, fertility 1–10. */
  temp: number;
  rain: number;
  fertility: number;
};

export type CityBase = { kind: 'city'; version: 1; seed: number };

export type Point = [number, number];
/** Edits replay in order over the generated city. Coordinates are metres on the city canvas. */
export type CityEdit =
  | { op: 'building'; at: Point; kind?: string; material?: Material; storeys?: number; name?: string }
  | { op: 'add'; polygon: Point[]; kind: string; material?: Material; storeys?: number }
  | { op: 'remove'; polygon: Point[] }
  | { op: 'ward'; at: Point; kind: WardKind }
  | { op: 'road'; points: Point[]; width: number }
  | { op: 'wall'; points: Point[] | 'none' }
  | { op: 'tower' | 'gate' | 'remove feature'; at: Point };

export type Building = {
  id: number;
  polygon: Point[];
  /** Catalog key, or 'house'. */
  kind: string;
  material: Material;
  storeys: number;
  class: WealthClass;
  ward: number;
  name?: string;
};
export type Ward = { polygon: Point[]; kind: WardKind; wealth: number; walled: boolean };
export type Street = { points: Point[]; width: number; kind: 'arterial' | 'street' | 'alley' | 'road' };
export type City = {
  shallows?: Point[][]; relief?: Site['relief']; gardens?: Point[][]; tracks?: Point[][]; stairs?: Point[][]; mole?: Point[];
  era?: Era; biome?: string; squares?: Point[][]; slipways?: Point[][];
  /** Square canvas side in metres; the city centre is at [size/2, size/2]. */
  size: number;
  plan: CityPlan;
  /** Ground raster: res × res elevations (m), row-major from the top left. */
  res: number;
  ground: Float32Array;
  water: Point[][];
  river: Point[] | null;
  wards: Ward[];
  streets: Street[];
  bridges: { points: Point[]; width: number }[];
  wall: { line: Point[]; towers: Point[]; gates: Point[]; kind: WallKind } | null;
  buildings: Building[];
  port: { warehouses?: Point[][]; ships?: { at: Point; angle: number; scale: number; kind: string }[]; breakwater?: Point[]; piers: Point[][]; quays: Point[][]; lighthouse: Point | null };
  fields: { polygon: Point[]; kind: 'strips' | 'orchard' | 'pasture' }[];
  trees: Point[];
  /** Placed buildings per kind, and edits that hit nothing. */
  stats: { placed: Record<string, number>; skipped: number };
};
