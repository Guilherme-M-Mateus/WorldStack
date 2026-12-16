import type * as Y from 'yjs';
import { ValidationError, newId } from './schema.js';
import { isBound, resolver, startOf } from './time.js';
import type { Bound } from './time.js';

export const MAP_TYPE = '019b1234-57ab-7000-8000-000000000001';
export type MapBase = { kind: 'image'; hash: string };
// Fractional image coordinates, measured from the top left.
// An optional from/to range limits when the pin shows (from inclusive, to exclusive).
export type MapPin = { type: 'Point'; coordinates: [number, number]; entityId: string; from?: Bound; to?: Bound };

export function isMapBase(value: unknown): value is MapBase {
  const base = value as MapBase;
  return base?.kind === 'image' && typeof base.hash === 'string' && /^[a-f0-9]{64}$/.test(base.hash)
    && Object.keys(base).length === 2;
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
