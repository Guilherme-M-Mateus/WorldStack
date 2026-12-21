import { isCityBase, type CityBase } from './city/index.js';
import { isTerrain, type TerrainBase } from './terrain.js';
import type * as Y from 'yjs';
import { ValidationError, newId } from './schema.js';
import { isBound, resolver, startOf } from './time.js';
import type { Bound } from './time.js';

export const MAP_TYPE = '019b1234-57ab-7000-8000-000000000001';
export type MapBase = CityBase | TerrainBase | { kind: 'image'; hash: string; tiles?: { width: number; height: number; hashes: string[][] } };
// Fractional image coordinates, measured from the top left.
// An optional from/to range limits when the pin shows (from inclusive, to exclusive).
export type MapPin = { type: 'Point'; coordinates: [number, number]; entityId: string; from?: Bound; to?: Bound };

export function isMapBase(value: unknown): value is MapBase {
  if (isTerrain(value) || isCityBase(value)) return true;
  const base = value as MapBase;
  return base?.kind === 'image' && typeof base.hash === 'string' && /^[a-f0-9]{64}$/.test(base.hash)
    && keys(base, 'kind hash tiles') && (!('tiles' in base) || validTiles(base.tiles));
}

function validTiles(t: Extract<MapBase, { kind: 'image' }>['tiles']) {
  if (!t || !keys(t, 'width height hashes') || ![t.width, t.height].every(n => Number.isInteger(n) && n > 0 && n <= 65536)
    || t.width * t.height > 128 * 1024 * 1024 || !Array.isArray(t.hashes)) return false;
  const levels = tileLevels(t.width, t.height);
  return t.hashes.length === levels.length && levels.every(({ cols, rows }, i) => {
    const hashes = t.hashes[i];
    return Array.isArray(hashes) && hashes.length === cols * rows && hashes.every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h));
  });
}

export function isMapPin(value: unknown): value is MapPin {
  const pin = value as MapPin;
  return pin?.type === 'Point' && typeof pin.entityId === 'string' && pin.entityId.length > 0 && pin.entityId.length <= 100
    && Array.isArray(pin.coordinates) && pin.coordinates.length === 2
    && pin.coordinates.every(n => Number.isFinite(n) && n >= 0 && n <= 1)
    && Object.keys(pin).every(k => ['type', 'coordinates', 'entityId', 'from', 'to'].includes(k))
    && (pin.from === undefined || isBound(pin.from)) && (pin.to === undefined || isBound(pin.to));
}

export function mapPins(doc: Y.Doc): [string, MapPin][] {
  if (!doc.share.has('map')) return [];
  return [...doc.getMap('map')].filter((pair): pair is [string, MapPin] => isMapPin(pair[1]));
}

/** "Moves here": the pin ends at `at` and a new pin for the same entity starts there, like recordChange. */
export function movePinAt(index: Y.Doc, doc: Y.Doc, key: string, coordinates: [number, number], at: Bound): void {
  const resolve = resolver(index);
  const day = resolve(at);
  if (day === undefined) throw new ValidationError('That event has no date yet');
  const map = doc.getMap<MapPin>('map');
  const pin = map.get(key);
  if (!isMapPin(pin) || !isMapPin({ ...pin, coordinates })) throw new ValidationError('Invalid pin');
  if (startOf(pin, resolve) === day) { map.set(key, { ...pin, coordinates }); return; } // moving again the same day replaces that move
  const next: MapPin = { type: 'Point', coordinates, entityId: pin.entityId, from: at };
  if (pin.to !== undefined) next.to = pin.to;
  doc.transact(() => {
    map.set(key, { ...pin, to: at });
    map.set('pin:' + newId(), next);
  });
}

export type MapPoint = MapPin['coordinates'];
export type MapSettings = {
  pixels: number;
  unit: string;
  grid: 'none' | 'square' | 'hex';
  size: number;
  x: number;
  y: number;
};
export type MapShape =
  | { type: 'Polygon'; territory?: true; coordinates: MapPoint[]; entityId: string; color: string }
  | { type: 'LineString'; entityId?: string; coordinates: MapPoint[]; speed?: number; color: string }
  | { type: 'Label'; coordinates: MapPoint; text: string; color: string }
  | { type: 'Fog'; coordinates: MapPoint[] };
/** Territory a faction or person holds over terrain cells, optionally limited to a date range like pins. */
export type MapClaim = { type: 'Claim'; entityId: string; cells: number[]; color: string; from?: Bound; to?: Bound };
export type MapFeature = MapPin | MapShape | MapClaim;

export function isMapClaim(value: unknown): value is MapClaim {
  const c = value as MapClaim;
  return c?.type === 'Claim' && keys(c, 'type entityId cells color from to') && typeof c.entityId === 'string'
    && !!c.entityId && c.entityId.length <= 100 && typeof c.color === 'string' && /^#[a-f0-9]{6}$/i.test(c.color)
    && Array.isArray(c.cells) && c.cells.length <= 40000 && c.cells.every(n => Number.isInteger(n) && n >= 0 && n < 40000)
    && (c.from === undefined || isBound(c.from)) && (c.to === undefined || isBound(c.to));
}

const keys = (v: object, allowed: string) => Object.keys(v).every(k => allowed.split(' ').includes(k));
const positive = (n: unknown) => typeof n === 'number' && n >= 0.000001 && n <= 1e9;
const point = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && n >= 0 && n <= 1);

export function isMapSettings(value: unknown): value is MapSettings {
  const s = value as MapSettings;
  return !!s && keys(s, 'pixels unit grid size x y') && positive(s.pixels) && positive(s.size)
    && typeof s.unit === 'string' && !!s.unit.trim() && s.unit.length <= 24
    && (s.grid === 'none' || s.grid === 'square' || s.grid === 'hex')
    && [s.x, s.y].every(n => Number.isFinite(n) && Math.abs(n) <= 1e7);
}

export function isMapShape(value: unknown): value is MapShape {
  const s = value as MapShape;
  if (!s || typeof s !== 'object') return false;
  if (s.type !== 'Fog' && (typeof s.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(s.color))) return false;
  if (s.type === 'Label') return keys(s, 'type coordinates text color') && point(s.coordinates)
    && typeof s.text === 'string' && !!s.text.trim() && s.text.length <= 200;
  if (!Array.isArray(s.coordinates) || s.coordinates.length > 4096 ||
      s.coordinates.length < (s.type === 'LineString' ? 2 : 3) || !s.coordinates.every(point)) return false;
  if (s.type === 'Fog') return keys(s, 'type coordinates');
  if (s.type === 'Polygon') return keys(s, 'type coordinates entityId color territory') && (!('territory' in s) || s.territory === true)
    && typeof s.entityId === 'string' && !!s.entityId && s.entityId.length <= 100;
  return s.type === 'LineString' && keys(s, 'type coordinates speed color entityId') && (!('entityId' in s) || typeof s.entityId === 'string' && !!s.entityId && s.entityId.length <= 100) && (s.speed === undefined || positive(s.speed));
}

export function isMapFeature(key: string, value: unknown): value is MapFeature {
  if (/^claim:[a-f0-9-]{36}$/.test(key)) return isMapClaim(value);
  return /^pin:[a-f0-9-]{36}$/.test(key) ? isMapPin(value) : /^shape:[a-f0-9-]{36}$/.test(key) && isMapShape(value);
}

export function pathLength(points: MapPoint[], width: number, height: number, pixels: number) {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i]!, [a, b] = points[i - 1]!;
    length += Math.hypot((x - a) * width, (y - b) * height);
  }
  return length / pixels;
}

// Recipient snapshots live only in known/<user>. A lifted mask never grants other features.
export function mapFeatures(doc: Y.Doc, gm?: Y.Doc, known?: Y.Doc) {
  const features = new Map<string, MapFeature>();
  for (const source of [doc, gm]) {
    if (source?.share.has('map')) for (const [key, value] of source.getMap('map'))
      if (isMapFeature(key, value)) features.set(key, value);
  }
  if (known && !gm) {
    const prefix = doc.getMap('meta').get('id') + '/';
    for (const [id, value] of known.getMap('maps')) {
      if (!id.startsWith(prefix)) continue;
      const key = id.slice(prefix.length);
      if (value === 'lifted' && features.get(key)?.type === 'Fog') features.delete(key);
      else if (!features.has(key) && isMapFeature(key, value)) features.set(key, value);
    }
  }
  return features;
}

export const TILE_SIZE = 512;
export function tileLevels(width: number, height: number) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new ValidationError('Invalid tile dimensions');
  const levels = [];
  for (let scale = 1; ; scale *= 2) {
    const cols = Math.ceil(width / (scale * TILE_SIZE)), rows = Math.ceil(height / (scale * TILE_SIZE));
    levels.push({ scale, cols, rows });
    if (cols <= 1 && rows <= 1) return levels;
  }
}
