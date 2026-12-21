import { biomes } from '../geo/types.js';
import { goods, kindOf } from './catalog.js';
import { classes, economies, eras, layouts, materials, portKinds, styles, tiers, wallKinds, wardKinds,
  type CityBase, type CityEdit, type CityParams, type Site } from './types.js';

export const cityEditLimit = 16384;
type Check = (v: unknown) => boolean;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const range = (min: number, max: number): Check => v => typeof v === 'number' && v >= min && v <= max;
const int = (min: number, max: number): Check => v => Number.isInteger(v) && range(min, max)(v);
const oneOf = (options: readonly string[]): Check => v => typeof v === 'string' && options.includes(v);
const shape = (required: Record<string, Check>, optional: Record<string, Check> = {}): Check => v =>
  object(v) && Object.keys(required).every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k =>
    Object.hasOwn(required, k) ? required[k]!(v[k]) : Object.hasOwn(optional, k) && optional[k]!(v[k]));
const list = (check: Check, min: number, max: number): Check => v =>
  Array.isArray(v) && v.length >= min && v.length <= max && Array.from(v).every(check);
const shares = (keys: readonly string[], all = false): Check => v => {
  if (!object(v) || all && Object.keys(v).length !== keys.length) return false;
  let sum = 0;
  for (const [k, x] of Object.entries(v)) {
    if (!keys.includes(k) || !range(0, 1)(x)) return false;
    sum += x as number;
  }
  return Math.abs(sum - 1) < 1e-6;
};
const material = oneOf(materials);
const products = list(oneOf(goods.map(g => g.key)), 0, goods.length);
const overrides = shape({}, {
  tier: oneOf(tiers), area: range(.01, 100000), density: range(.01, 10000), householdSize: range(1, 50),
  households: int(1, 500000), classes: shares(classes, true), districts: shares(wardKinds), materials: shares(materials),
  counts: v => object(v) && Object.entries(v).every(([k, x]) => !!kindOf(k) && int(0, 10000)(x)),
  wall: shape({ kind: oneOf(wallKinds), material, height: range(0, 100), towers: int(0, 10000), gates: int(0, 1000), enclose: range(0, 1) }),
  port: shape({ kind: oneOf(portKinds), piers: int(0, 10000), quay: range(0, 100000), shipyards: int(0, 3), lighthouse: v => typeof v === 'boolean' }),
  exports: products, imports: products, layout: oneOf(layouts.slice(1)),
});
const params = shape({ population: int(20, 500000), wealth: int(1, 10), defense: int(0, 10), notables: int(0, 100),
  economy: shape(Object.fromEntries(economies.map(k => [k, int(0, 10)]))), era: oneOf(eras), layout: oneOf(layouts), style: oneOf(styles), overrides });
const base = shape({ kind: v => v === 'city', version: v => v === 1, seed: int(0, 2147483647) });
const angle = Number.isFinite, offset = range(-1, 1);
const site = shape({ elevation: range(-11000, 9000), relief: int(0, 2), slope: range(0, 35), downhill: angle,
  biome: oneOf(biomes.map(b => b.name)), temp: range(-60, 60), rain: range(0, 20000), fertility: int(1, 10) }, {
  roads: list(shape({ angle, kind: oneOf(['road', 'track']) }), 0, 8),
  coast: shape({ angle, offset, kind: oneOf(['sea', 'lake']) }), river: shape({ angle, offset, width: range(1, 3000) }),
});
const at = list(range(0, 20000), 2, 2), polygon = list(at, 3, 512);
const kind: Check = v => typeof v === 'string' && !!kindOf(v);
const storeys = int(1, 20);
const op: Check = v => typeof v === 'string';
const feature = shape({ op, at });
const edits: Record<CityEdit['op'], Check> = {
  building: shape({ op, at }, { kind, material, storeys, name: v => typeof v === 'string' && v.length <= 80 }),
  add: shape({ op, polygon, kind }, { material, storeys }), remove: shape({ op, polygon }),
  ward: shape({ op, at, kind: oneOf(wardKinds) }), road: shape({ op, points: list(at, 2, 512), width: range(1, 40) }),
  wall: shape({ op, points: v => v === 'none' || polygon(v) }), tower: feature, gate: feature, 'remove feature': feature,
};

export const isCityParams = (v: unknown): v is CityParams => params(v);
export const isCityBase = (v: unknown): v is CityBase => base(v);
export const isSite = (v: unknown): v is Site => site(v);
export const isCityEdit = (v: unknown): v is CityEdit => object(v) && typeof v.op === 'string' &&
  Object.hasOwn(edits, v.op) && edits[v.op as CityEdit['op']](v);
