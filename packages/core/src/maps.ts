import type * as Y from 'yjs';

export const MAP_TYPE = '019b1234-57ab-7000-8000-000000000001';
export type MapBase = { kind: 'image'; hash: string };
// Fractional image coordinates, measured from the top left.
export type MapPin = { type: 'Point'; coordinates: [number, number]; entityId: string };

export function isMapBase(value: unknown): value is MapBase {
  const base = value as MapBase;
  return base?.kind === 'image' && typeof base.hash === 'string' && /^[a-f0-9]{64}$/.test(base.hash)
    && Object.keys(base).length === 2;
}

export function isMapPin(value: unknown): value is MapPin {
  const pin = value as MapPin;
  return pin?.type === 'Point' && typeof pin.entityId === 'string' && pin.entityId.length > 0 && pin.entityId.length <= 100
    && Array.isArray(pin.coordinates) && pin.coordinates.length === 2
    && pin.coordinates.every(n => Number.isFinite(n) && n >= 0 && n <= 1) && Object.keys(pin).length === 3;
}

export function mapPins(doc: Y.Doc): [string, MapPin][] {
  if (!doc.share.has('map')) return [];
  return [...doc.getMap('map')].filter((pair): pair is [string, MapPin] => isMapPin(pair[1]));
}
