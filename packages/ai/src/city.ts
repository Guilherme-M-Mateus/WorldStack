import type * as Y from 'yjs';
import * as C from '@worldstack/core';
import { arg } from './args.js';

export function cityOf(doc: Y.Doc) {
  const map = doc.getMap('map');
  const base = map.get('base'), params = map.get('city'), site = map.get('site');
  return C.isCityBase(base) && C.isCityParams(params) && C.isSite(site)
    ? { base, params, site, edits: doc.getArray('strokes').toArray().filter(C.isCityEdit) } : null;
}

// Keep the full edit history in the key: two maps can share a seed and last edit.
const cache = new Map<string, C.City>();
export function cityWorld({ base, params, site, edits }: NonNullable<ReturnType<typeof cityOf>>) {
  const key = JSON.stringify([base, params, site, edits]);
  let city = cache.get(key);
  if (!city) {
    city = C.generateCity(base.seed, params, site, edits);
    cache.set(key, city);
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
  }
  return city;
}

export function mergeCityParams(input: unknown, current: C.CityParams, site: C.Site): C.CityParams {
  const params = arg<Record<string, unknown>>(input, 'params', 'object', true) ?? {};
  if (Object.hasOwn(params, 'overrides')) throw new Error('Pass overrides alongside params.');
  const economy = arg<Record<string, unknown>>(params, 'economy', 'object', !Object.hasOwn(params, 'economy'));
  const patch = arg<Record<string, unknown>>(input, 'overrides', 'object', true) ?? {};
  const plan = C.planCity(current, site);
  const overrides: Record<string, unknown> = { ...current.overrides };
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(plan, key)) throw new Error(`Unknown city override ${key}`);
    if (value === null) delete overrides[key];
    else if (key === 'counts') {
      const counts: Record<string, unknown> = { ...current.overrides.counts };
      for (const [kind, count] of Object.entries(arg<Record<string, unknown>>(patch, 'counts', 'object'))) {
        if (!C.kindOf(kind)) throw new Error(`Unknown building kind ${kind} in counts`);
        if (count === null) delete counts[kind];
        else counts[kind] = count;
      }
      if (Object.keys(counts).length) overrides.counts = counts;
      else delete overrides.counts;
    } else overrides[key] = value;
  }
  const next = { ...current, ...params, economy: { ...current.economy, ...economy }, overrides };
  if (!C.isCityParams(next)) throw new Error('Invalid city params or overrides. Check field names, ranges and required override values.');
  return next;
}

export function mergeCitySite(input: unknown, current: C.Site) {
  const site = { ...current, ...arg<object>(input, 'site', 'object', true) };
  if (!C.isSite(site)) throw new Error('Invalid city site. Check biome, numeric ranges and river or coast fields.');
  return site;
}

export function cityEdits(items: unknown[], city: C.City, era: C.CityEra): C.CityEdit[] {
  if (items.length > 256) throw new Error('At most 256 city edits per proposal');
  const point = (p: unknown) => {
    if (!Array.isArray(p) || p.length !== 2 || !Array.from(p).every(n => Number.isFinite(n) && n >= 0 && n <= 1))
      throw new Error('Coordinates must be [x, y] fractions between 0 and 1');
    return p.map(n => n * city.size);
  };
  return Array.from(items, (item, i) => {
    try {
      const op = arg<string>(item, 'op', 'string').trim().toLowerCase();
      const edit = { ...item as Record<string, unknown>, op };
      const data: Record<string, unknown> = edit;
      if ('at' in data) data.at = point(data.at);
      for (const key of ['polygon', 'points']) {
        if (!Object.hasOwn(data, key) || key === 'points' && op === 'wall' && data[key] === 'none') continue;
        const vertices = arg<unknown[]>(data, key, 'array');
        if (vertices.length > 512) throw new Error('At most 512 vertices per edit');
        data[key] = Array.from(vertices, point);
      }
      if (typeof data.kind === 'string') {
        const name = data.kind.trim().toLowerCase();
        if (op === 'ward') data.kind = name;
        else data.kind = C.catalog.find(k => k.key.toLowerCase() === name)?.key ?? C.catalog.find(k => C.kindName(k.key, era).toLowerCase() === name)?.key ?? name;
      }
      if (!C.isCityEdit(data)) throw new Error(`Invalid ${op} edit. Check the fields and kind.`);
      return data;
    } catch (e) {
      throw new Error(`edits ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}
