import { cityEditLimit, isCityBase, isCityEdit, isCityParams, isSite } from './city/validate.js';
import { editLimit, isEdit, isClimate, isPlane, isTerrain, isLegacyMapValue, isLegacyStroke, isLegacyTerrain } from './terrain.js';
import { MAP_TYPE, isMapBase, isMapFeature, isMapSettings } from './maps.js';
import * as Y from 'yjs';
import { validateCalendar } from './calendar.js';
import { isWorldDate } from './dates.js';
import { FIELD_KINDS } from './schema.js';
import type { FieldKind } from './schema.js';
import { MAX_TIMELINE_ENTRIES, isRange, isTimeline } from './time.js';
import { OPTION_KEYS } from './types.js';

/**
 * Structural checks for docs received from untrusted peers (the sync server runs them on every incoming update).
 * They reject shapes the app could never write — wrong types, unknown roots, malformed ranges — but not values
 * that only conflict with their field, because concurrent edits produce those legitimately ("kept and flagged").
 * Each returns a list of problems; empty means the doc is acceptable.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown, max = 1000): v is string => typeof v === 'string' && v.length <= max;
const isStringList = (v: unknown, max = 10_000): v is string[] => Array.isArray(v) && v.length <= max && v.every((x) => isText(x));

/** A single value in a map root (its JSON) may be at most this big. */
const MAX_VALUE_JSON = 1_000_000;
const MAX_RICH_TEXT_DEPTH = 32;
const MAX_RICH_TEXT_NODES = 100_000;

/** Whether a type holds list content that is still there (the app never writes list content into a map root). */
function hasListContent(type: Y.AbstractType<any>): boolean {
  for (let item = type._start; item; item = item.right) if (!item.deleted) return true;
  return false;
}
const hasMapContent = (type: Y.AbstractType<any>) => [...type._map.values()].some((item) => !item.deleted);

/** An attribute or text format value (its JSON) may be at most this big. */
const MAX_ATTRIBUTE_JSON = 16 * 1024;
const SCRIPT_URL = /^(javascript|data|vbscript):/i;
const URL_KEY = /^(href|src|url)$/i;

/** Problem with an element attribute or text format value (`key`: its name): Yjs types, over 16 KB, or a script/data URL anywhere in it. */
function checkAttribute(key: string, value: unknown): string | undefined {
  if (value instanceof Y.AbstractType) return 'rich text attributes must be plain data';
  const json = JSON.stringify(value);
  if (json !== undefined && json.length > MAX_ATTRIBUTE_JSON) return 'a rich text attribute is over 16 KB';
  // only URL-bearing keys; browsers drop U+0000-U+0020 characters from a URL's start and tab/LF/CR anywhere in it
  const hasScriptUrl = (k: string, v: unknown): boolean =>
    typeof v === 'string'
      ? URL_KEY.test(k) && SCRIPT_URL.test(v.replace(/[\u0000-\u0020]/g, ''))
      : typeof v === 'object' && v !== null && Object.entries(v).some(([nk, nv]) => hasScriptUrl(nk, nv));
  return hasScriptUrl(key, value) ? 'rich text links may not be javascript:, data: or vbscript: URLs' : undefined;
}

/**
 * Rich text may only hold elements and text (text holds only strings: no embeds), with plain, small, script-free
 * attributes and formats; nested at most 32 deep, at most 100 000 nodes (elements, texts and text runs).
 */
function checkRichText(root: Y.XmlFragment, name: string): string[] {
  if (hasMapContent(root)) return [`root "${name}" must be rich text`];
  let nodes = 0;
  const attributes = (values: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(values)) {
      const problem = checkAttribute(k, v);
      if (problem) return problem;
    }
    return undefined;
  };
  const walk = (parent: Y.XmlFragment, depth: number): string | undefined => {
    for (const child of parent.toArray()) {
      if (++nodes > MAX_RICH_TEXT_NODES) return 'too much rich text';
      if (child instanceof Y.XmlText) {
        const problem = attributes(child.getAttributes());
        if (problem) return problem;
        for (const run of child.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
          if (++nodes > MAX_RICH_TEXT_NODES) return 'too much rich text';
          if (typeof run.insert !== 'string') return 'rich text may only hold text, not embeds';
          const formatProblem = attributes(run.attributes ?? {});
          if (formatProblem) return formatProblem;
        }
        continue;
      }
      if (!(child instanceof Y.XmlElement)) return 'rich text may only hold elements and text';
      if (depth > MAX_RICH_TEXT_DEPTH) return 'rich text nested too deeply';
      const problem = attributes(child.getAttributes()) ?? walk(child, depth + 1);
      if (problem) return problem;
    }
    return undefined;
  };
  const problem = walk(root, 1);
  return problem ? [`${name}: ${problem}`] : [];
}

/** Roots a doc may contain; anything else was not written by WorldStack. Also checks each root's content shape. */
function checkRoots(doc: Y.Doc, allowed: Record<string, 'map' | 'xml' | 'array'>): string[] {
  const out: string[] = [];
  for (const [name, type] of doc.share) {
    const want = allowed[name];
    if (!want) {
      out.push(`unexpected root "${name}"`);
      continue;
    }
    // roots created by a remote update arrive as AbstractType until first accessed with a getter (which converts them)
    const untyped = type.constructor === Y.AbstractType;
    if (want === 'array') {
      if ((!untyped && !(type instanceof Y.Array)) || hasMapContent(type)) out.push('Invalid stroke array');
      continue;
    }
    if (want === 'xml') {
      if (!untyped && !(type instanceof Y.XmlFragment)) out.push(`root "${name}" must be rich text`);
      else out.push(...checkRichText(doc.getXmlFragment(name), name));
      continue;
    }
    if ((!untyped && !(type instanceof Y.Map)) || hasListContent(type)) {
      out.push(`root "${name}" must be a map`);
      continue;
    }
    for (const [key, v] of doc.getMap<unknown>(name)) {
      const json = JSON.stringify(v instanceof Y.AbstractType ? v.toJSON() : v);
      if (json !== undefined && json.length > MAX_VALUE_JSON) out.push(`${name} ${key}: value over 1 MB`);
    }
  }
  return out;
}

function checkFieldDef(f: unknown, where: string): string[] {
  if (!(f instanceof Y.Map)) return [`${where}: field must be a map`];
  const id = f.get('id');
  const label = f.get('label');
  const kind = f.get('kind') as FieldKind;
  const options: unknown = f.get('options');
  const out: string[] = [];
  if (!isText(id, 100) || !id) out.push(`${where}: field id must be text`);
  if (!isText(label) || !label.trim()) out.push(`${where}: field label must be text`);
  if (!FIELD_KINDS.includes(kind)) out.push(`${where}: unknown field kind`);
  if (f.get('gmOnly') !== undefined && typeof f.get('gmOnly') !== 'boolean') out.push(`${where}: gmOnly must be true or false`);
  if (!isObj(options)) return [...out, `${where}: field options must be an object`];
  for (const k of Object.keys(options)) if (!OPTION_KEYS[kind]?.includes(k)) out.push(`${where}: option ${k} does not apply`);
  if (options.choices !== undefined && !isStringList(options.choices, 1000)) out.push(`${where}: choices must be text`);
  if (options.many !== undefined && typeof options.many !== 'boolean') out.push(`${where}: many must be true or false`);
  // stale type ids are allowed: a type removed on one client may still be named here on another
  if (options.allowedTypes !== undefined && !isStringList(options.allowedTypes, 1000)) out.push(`${where}: allowedTypes must be ids`);
  return out;
}

/** The world index doc: meta, types, entities, calendars. */
export function checkIndexDoc(index: Y.Doc): string[] {
  const out = checkRoots(index, { meta: 'map', types: 'map', entities: 'map', calendars: 'map' });
  if (out.length) return out;
  const meta = index.getMap<unknown>('meta').toJSON();
  // Terrain v1 biome table: no longer used, still accepted so old worlds stay editable.
  if (meta.biomes !== undefined && !(Array.isArray(meta.biomes) && meta.biomes.length <= 64)) out.push('Invalid biome table');
  if (meta.id !== undefined && !isText(meta.id, 100)) out.push('meta.id must be text');
  if (meta.name !== undefined && !isText(meta.name)) out.push('meta.name must be text');
  if (meta.description !== undefined && !isText(meta.description, 100_000)) out.push('meta.description must be text');
  if (meta.schemaVersion !== undefined && !Number.isSafeInteger(meta.schemaVersion)) out.push('meta.schemaVersion must be an integer');
  if (meta.campaignDate !== undefined && !isWorldDate(meta.campaignDate)) out.push('meta.campaignDate must be a date');
  if (meta.defaultCalendar !== undefined && !isText(meta.defaultCalendar, 100)) out.push('meta.defaultCalendar must be an id');

  for (const [id, t] of index.getMap<unknown>('types')) {
    if (!(t instanceof Y.Map)) {
      out.push(`type ${id} must be a map`);
      continue;
    }
    if (t.get('id') !== id) out.push(`type ${id}: id mismatch`);
    if (!isText(t.get('name')) || !isText(t.get('icon'), 100) || !isText(t.get('color'), 100)) out.push(`type ${id}: name, icon and color must be text`);
    const fields = t.get('fields');
    if (!(fields instanceof Y.Array)) out.push(`type ${id}: fields must be a list`);
    else fields.forEach((f, i) => out.push(...checkFieldDef(f, `type ${id} field ${i}`)));
  }

  for (const [id, e] of index.getMap<unknown>('entities')) {
    if (!(e instanceof Y.Map)) {
      out.push(`entity ${id} must be a map`);
      continue;
    }
    if (!isText(e.get('typeId'), 100) || !isText(e.get('name'))) out.push(`entity ${id}: typeId and name must be text`);
    if (e.get('updated') !== undefined && !Number.isFinite(e.get('updated'))) out.push(`entity ${id}: updated must be a number`);
    if (e.get('owners') !== undefined && !isStringList(e.get('owners'), 100)) out.push(`entity ${id}: owners must be user ids`);
    if (e.get('exists') !== undefined && !isRange(e.get('exists'))) out.push(`entity ${id}: exists must be a date range`);
  }

  for (const [id, c] of index.getMap<unknown>('calendars')) {
    try {
      if (!isObj(c) || c.id !== id) throw new Error('id mismatch');
      validateCalendar(c as never);
    } catch (err) {
      out.push(`calendar ${id}: ${err instanceof Error ? err.message : 'invalid'}`);
    }
  }
  return out;
}

/** An entity doc. `id` is the entity id the doc is stored under; the doc must describe that entity. */
export function checkEntityDoc(doc: Y.Doc, id: string): string[] {
  const out = checkRoots(doc, { meta: 'map', fields: 'map', attention: 'map', strokes: 'array', map: 'map', body: 'xml' });
  if (out.length) return out;
  const meta = doc.getMap<unknown>('meta').toJSON();
  // an empty doc is fine: a client may connect before it has written anything
  if (Object.keys(meta).length > 0) {
    if (meta.id !== id) out.push('meta.id must match the document');
    if (!isText(meta.typeId, 100) || !isText(meta.name)) out.push('meta.typeId and meta.name must be text');
    if (meta.exists !== undefined && !isRange(meta.exists)) out.push('meta.exists must be a date range');
  }
  if (doc.share.has('strokes')) {
    if (meta.typeId !== MAP_TYPE) out.push('Only maps have terrain strokes');
    const base = doc.getMap('map').get('base'), strokes = doc.getArray('strokes');
    if (isCityBase(base)) {
      if (strokes.length > cityEditLimit || !strokes.toArray().every(isCityEdit)) out.push('Invalid city strokes');
    } else {
      const terrain = isTerrain(base);
      if (strokes.length > editLimit || !strokes.toArray().every(s => isEdit(s) || (!terrain && isLegacyStroke(s))))
        out.push('Invalid terrain strokes');
    }
  }
  if (doc.share.has('map')) {
    for (const [key, value] of doc.getMap('map')) {
      const valid = key === 'base' ? isMapBase(value) || isLegacyTerrain(value)
        : key === 'city' ? isCityParams(value)
        : key === 'site' ? isSite(value)
        : key === 'notables' ? value === true
        : key === 'settings' ? isMapSettings(value)
        : key === 'climate' ? isClimate(value) || isLegacyMapValue(key, value)
        : key === 'plane' ? isPlane(value)
        : key === 'checkpoint' ? isLegacyMapValue(key, value)
        : isMapFeature(key, value);
      if (meta.typeId !== MAP_TYPE || !valid) out.push('Invalid public map feature');
    }
  }
  out.push(...checkValues(doc));
  for (const [fieldId, v] of doc.getMap<unknown>('attention')) if (!isText(v)) out.push(`attention ${fieldId} must be text`);
  return out;
}

function checkValues(doc: Y.Doc) {
  const out: string[] = [];
  for (const [fieldId, v] of doc.getMap<unknown>('fields')) {
    if (v instanceof Y.AbstractType) out.push(`field ${fieldId}: values must be plain data`);
    else if (isObj(v) && 'timeline' in v) {
      if (!isTimeline(v)) out.push(`field ${fieldId}: malformed timeline`);
      else if (v.timeline.length > MAX_TIMELINE_ENTRIES) out.push(`field ${fieldId}: too many dated values`);
    }
  }
  return out;
}
export function checkGmDoc(doc: Y.Doc): string[] {
  const errors = checkRoots(doc, { fields: 'map', body: 'xml', scratch: 'xml', reveals: 'map', map: 'map' });
  if (errors.length) return errors;
  if (doc.share.has('map')) for (const [key, value] of doc.getMap('map'))
    if (!isMapFeature(key, value) || value.type === 'Fog') errors.push('Invalid GM map feature');
  for (const [id, r] of doc.getMap('reveals')) {
    if (
      !isObj(r) ||
      r instanceof Y.AbstractType ||
      r.snippetId !== id ||
      !isText(r.userId) ||
      !isText(r.sourceHash) ||
      !Number.isSafeInteger(r.at) ||
      !['field', 'entity', 'text'].includes(String(r.kind)) ||
      (r.kind === 'field' && !isText(r.fieldId))
    )
      errors.push('Invalid reveal ' + id);
  }
  return errors.concat(checkValues(doc));
}
