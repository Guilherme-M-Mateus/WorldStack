import { cityEditLimit, isCityBase, isCityEdit, isCityParams, isSite } from './city/validate.js';
import { editLimit, isClimate, isEdit, isPlane, isTerrain } from './terrain.js';
import * as Y from 'yjs';
import { parse, stringify } from 'yaml';
import { formatDate } from './calendar.js';
import { defaultCalendar } from './calendars.js';
import { isWorldDate } from './dates.js';
import type { WorldDate } from './dates.js';
import { entityBody, entityMeta, getFieldValues, listEntries, setExistence, setField } from './entity.js';
import { MAP_TYPE, isMapBase, isMapFeature, isMapPin, mapPins, isMapSettings } from './maps.js';
import type { MapPin } from './maps.js';
import { bodyChunks, bodyToMarkdown, markdownChunks } from './markdown.js';
import type { MarkdownContext } from './markdown.js';
import { parseDate } from './parse-date.js';
import { ValidationError, newId } from './schema.js';
import type { Snippet } from './audience.js';
import type { IndexEntry, FieldDef, TypeDef } from './schema.js';
import { isTimeline, sameValue } from './time.js';
import type { Bound, Range } from './time.js';
import { getType } from './types.js';

/** Markdown mirror file formats (foundation spec §3, plan 7). Pure: storage decides where files go and when. */

export class MirrorParseError extends Error {
  override name = 'MirrorParseError';
}

export interface MirrorContext extends MarkdownContext {
  index: Y.Doc;
  dateText(d: WorldDate): string;
  parseDateText(s: string): WorldDate | undefined;
  boundText(b: Bound): string;
  parseBoundText(s: string): Bound | undefined;
}

const RAW_DATE = /^=(-?\d+)\/(year|month|day)(\/c)?$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const unwrap = (s: string) => /^\[\[(.*)\]\]$/.exec(s.trim())?.[1] ?? s.trim();

/** Names, dates and anchors as written in the files of this world. Build once per batch of files: it reads the whole index. */
export function mirrorContext(index: Y.Doc): MirrorContext {
  const entries = listEntries(index);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const count = new Map<string, number>();
  for (const e of entries) count.set(e.name, (count.get(e.name) ?? 0) + 1);
  const cal = defaultCalendar(index);
  const ctx: MirrorContext = {
    index,
    ref(id) {
      const e = byId.get(id);
      if (!e) return id;
      return count.get(e.name)! > 1 || /[|[\]#]/.test(e.name) ? `${e.name}|${id}` : e.name;
    },
    lookup(ref) {
      const bar = ref.lastIndexOf('|');
      if (bar >= 0) return byId.has(ref.slice(bar + 1)) ? ref.slice(bar + 1) : undefined;
      if (byId.has(ref)) return ref;
      const named = entries.filter((e) => e.name === ref.trim());
      return named.length === 1 ? named[0]!.id : undefined;
    },
    dateText(d) {
      // only use the calendar's words when they read back as exactly the same date
      const text = cal && formatDate(cal, d);
      if (text && sameValue(parseDate(cal, text), d)) return text;
      return `=${d.day}/${d.precision}${d.circa ? '/c' : ''}`;
    },
    parseDateText(s) {
      const raw = RAW_DATE.exec(s.trim());
      if (raw) return { day: Number(raw[1]), precision: raw[2] as WorldDate['precision'], circa: !!raw[3] };
      return cal ? parseDate(cal, s) : undefined;
    },
    boundText(b) {
      return isWorldDate(b) ? ctx.dateText(b) : `@${ctx.ref(b.event)}${b.edge === 'end' ? '#end' : ''}`;
    },
    parseBoundText(s) {
      if (!s.trim().startsWith('@')) return ctx.parseDateText(s);
      const ref = s.trim().slice(1);
      const end = ref.endsWith('#end');
      const event = ctx.lookup(end ? ref.slice(0, -4) : ref);
      return event ? { event, edge: end ? 'end' : 'start' } : undefined;
    },
    bound(r) {
      return {
        ...(r.from !== undefined ? { from: ctx.boundText(r.from) } : {}),
        ...(r.to !== undefined ? { to: ctx.boundText(r.to) } : {}),
      };
    },
    parseBound(b) {
      const r: Range = {};
      for (const k of ['from', 'to'] as const) {
        if (b[k] === undefined) continue;
        const bound = typeof b[k] === 'string' ? ctx.parseBoundText(b[k]) : undefined;
        if (!bound) return undefined;
        r[k] = bound;
      }
      return r;
    },
  };
  return ctx;
}

/** A name as a file name: characters no file system accepts become `_`. */
export function fileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').replace(/[. ]+$/, '').slice(0, 120);
  return safe || '_';
}

const RESERVED = new Set(['id', 'type', 'name', 'exists', 'gm', 'revealed']);

/** Frontmatter key → field, public and GM-only. A label that is taken (or reserved) gets ` (2)`, ` (3)`… */
export function fieldKeys(type: TypeDef | undefined): { pub: Map<string, FieldDef>; gm: Map<string, FieldDef> } {
  const pub = new Map<string, FieldDef>();
  const gm = new Map<string, FieldDef>();
  for (const f of type?.fields ?? []) {
    const into = f.gmOnly ? gm : pub;
    let key = f.label;
    for (let n = 2; into.has(key) || (!f.gmOnly && RESERVED.has(key)); n++) key = `${f.label} (${n})`;
    into.set(key, f);
  }
  return { pub, gm };
}

function formatPlain(ctx: MirrorContext, f: FieldDef, v: unknown): unknown {
  if (f.kind === 'date' && isWorldDate(v)) return ctx.dateText(v);
  if (f.kind === 'link' && Array.isArray(v)) {
    const refs = v.map((id) => `[[${ctx.ref(String(id))}]]`);
    return !f.options.many && refs.length === 1 ? refs[0] : refs;
  }
  return structuredClone(v);
}

/** A field value as written in frontmatter; a timeline is a list of `{ value, from?, to? }`. */
export function formatValue(ctx: MirrorContext, f: FieldDef, v: unknown): unknown {
  if (!isTimeline(v)) return formatPlain(ctx, f, v);
  return v.timeline.map((e) => ({
    value: formatPlain(ctx, f, e.value),
    ...(e.from !== undefined ? { from: ctx.boundText(e.from) } : {}),
    ...(e.to !== undefined ? { to: ctx.boundText(e.to) } : {}),
  }));
}

type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

function parsePlain(ctx: MirrorContext, f: FieldDef, raw: unknown): Parsed {
  switch (f.kind) {
    case 'text':
      return { ok: true, value: typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : raw };
    case 'number':
      return { ok: true, value: typeof raw === 'string' && raw.trim() && Number.isFinite(Number(raw)) ? Number(raw) : raw };
    case 'date': {
      if (typeof raw !== 'string') return { ok: true, value: raw };
      const d = ctx.parseDateText(raw);
      return d ? { ok: true, value: d } : { ok: false, error: `cannot read the date "${raw}"` };
    }
    case 'list':
      return { ok: true, value: typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.map(String) : raw };
    case 'link': {
      const refs = typeof raw === 'string' ? [raw] : raw;
      if (!Array.isArray(refs)) return { ok: false, error: 'must be [[Name]] or a list of them' };
      const ids: string[] = [];
      for (const r of refs) {
        const id = typeof r === 'string' ? ctx.lookup(unwrap(r)) : undefined;
        if (!id) return { ok: false, error: `no entity named ${String(r)}` };
        ids.push(id);
      }
      return { ok: true, value: ids };
    }
    default:
      return { ok: true, value: raw };
  }
}

/** Reads a frontmatter value back into what `setField` takes (which then validates it). */
export function parseValue(ctx: MirrorContext, f: FieldDef, raw: unknown): Parsed {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (Array.isArray(raw) && raw.length && raw.every((e) => isObj(e) && 'value' in e)) {
    const timeline = [];
    for (const e of raw as Record<string, unknown>[]) {
      const value = parsePlain(ctx, f, e.value);
      if (!value.ok) return value;
      const entry: Record<string, unknown> = { value: value.value };
      for (const k of ['from', 'to'] as const) {
        if (e[k] === undefined || e[k] === null) continue;
        const b = typeof e[k] === 'string' ? ctx.parseBoundText(e[k]) : undefined;
        if (!b) return { ok: false, error: `cannot read the date "${String(e[k])}"` };
        entry[k] = b;
      }
      timeline.push(entry);
    }
    return { ok: true, value: { timeline } };
  }
  return parsePlain(ctx, f, raw);
}

export interface EntityFile {
  front: Record<string, unknown>;
  body: string;
  secret?: string;
}

/** An entity as a Markdown file. `withName` adds a `name` key, for when the file name can't carry the exact name. */
export function entityToMarkdown(ctx: MirrorContext, doc: Y.Doc, withName: boolean, parts:{gm?:Y.Doc;known?:string} = {}): string {
  const meta = entityMeta(doc);
  const type = getType(ctx.index, meta.typeId);
  const values = getFieldValues(doc);
  const front: Record<string, unknown> = { id: meta.id, type: type?.name ?? meta.typeId };
  if (withName) front.name = meta.name;
  if (meta.exists) front.exists = ctx.bound(meta.exists);
  const { pub, gm } = fieldKeys(type);
  for (const [key, f] of pub) if (f.id in values) front[key] = formatValue(ctx, f, values[f.id]);
  const privateValues = parts.gm ? getFieldValues(parts.gm) : {};
  const hidden = Object.fromEntries([...gm].filter(([,f])=>f.id in privateValues)
    .map(([key,f])=>[key,formatValue(ctx,f,privateValues[f.id])]));
  const revealed = Object.fromEntries([...gm.values()].filter(f=>f.id in values)
    .map(f=>[f.id,formatValue(ctx,f,values[f.id])]));
  if (Object.keys(hidden).length) front.gm = hidden;
  if (Object.keys(revealed).length) front.revealed = revealed;
  const body = tableBody(bodyToMarkdown(entityBody(doc),ctx),ctx,parts);
  return `---\n${stringify(front, { lineWidth: 0 })}---\n${body ? `\n${body}\n` : ''}`;
}

/** Splits a file into frontmatter and body. A file without frontmatter is all body. Throws MirrorParseError. */
export function parseEntityFile(text: string): EntityFile {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/.exec(src);
  if (!m) return { front: {}, ...splitTable(src) };
  let front: unknown;
  try {
    front = parse(m[1]!) ?? {};
  } catch (e) {
    throw new MirrorParseError(e instanceof Error ? e.message : String(e));
  }
  if (!isObj(front)) throw new MirrorParseError('The frontmatter must be a list of key: value lines');
  return { front, ...splitTable(src.slice(m[0].length)) };
}

const EMPTY: EntityFile = { front: {}, body: '' };

/**
 * Applies what the user changed between `base` (what the app last wrote, undefined for a new file) and `theirs`
 * (the file now) to the entity doc, keeping whatever else changed in the doc meanwhile. Values that don't
 * validate are skipped. Returns the problems, one line each.
 */
export function applyEntityFile(ctx: MirrorContext, doc: Y.Doc, base: EntityFile | undefined, theirs: EntityFile, parts:{gm?:Y.Doc;owner?:Y.Doc} = {}): string[] {
  const was = base ?? EMPTY;
  const problems: string[] = [];
  const meta = entityMeta(doc);
  const type = getType(ctx.index, meta.typeId);
  if (theirs.front.type !== undefined && theirs.front.type !== was.front.type && theirs.front.type !== type?.name) {
    problems.push('type can only be changed in the app');
  }
  const { pub, gm } = fieldKeys(type);
  const gmOf = (f: EntityFile) => (isObj(f.front.gm) ? f.front.gm : {});
  const sets: [Map<string, FieldDef>, Record<string, unknown>, Record<string, unknown>, string][] = [
    [pub, was.front, theirs.front, ''],
    [gm, gmOf(was), gmOf(theirs), 'gm.'],
    [new Map([...gm.values()].map(f=>[f.id,f])), isObj(was.front.revealed)?was.front.revealed:{},
      isObj(theirs.front.revealed)?theirs.front.revealed:{}, 'revealed.'],
  ];
  doc.transact(() => {
    for (const [fields, before, after, prefix] of sets) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if ((!prefix && RESERVED.has(key)) || sameValue(before[key] ?? null, after[key] ?? null)) continue;
        const f = fields.get(key);
        if (!f) {
          problems.push(`${prefix}${key}: no such field`);
          continue;
        }
        const parsed = parseValue(ctx, f, after[key]);
        if (!parsed.ok) {
          problems.push(`${prefix}${key}: ${parsed.error}`);
          continue;
        }
        try {
          if (prefix==='gm.' && !parts.gm) throw new ValidationError('GM access required');
          if (prefix==='revealed.' && !doc.getMap('fields').has(f.id)) throw new ValidationError('Reveal in the app');
          setField(ctx.index,doc,f.id,parsed.value,prefix==='gm.' ? parts.gm : doc);
        } catch (e) {
          if (!(e instanceof ValidationError)) throw e;
          problems.push(`${prefix}${key}: ${e.message}`);
        }
      }
    }
    if (!sameValue(was.front.exists ?? null, theirs.front.exists ?? null)) {
      const raw = theirs.front.exists;
      const range = raw === undefined || raw === null ? null : isObj(raw) ? ctx.parseBound(raw as { from?: string; to?: string }) : undefined;
      if (range === undefined) problems.push('exists: cannot read these dates');
      else {
        try {
          setExistence(parts.owner ?? ctx.index, doc, range);
        } catch (e) {
          if (!(e instanceof ValidationError)) throw e;
          problems.push(`exists: ${e.message}`);
        }
      }
    }
    if (was.body !== theirs.body) mergeBody(ctx, doc, was.body, theirs.body);
    if ((was.secret ?? '') !== (theirs.secret ?? '')) {
      if (!parts.gm) problems.push('GM access required');
      else mergeBody(ctx,parts.gm,was.secret ?? '',theirs.secret ?? '');
    }

  });
  return problems;
}

/** Pairs of equal items (i in a, j in b) on a longest common subsequence. */
function lcs(a: string[], b: string[]): Map<number, number> {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out = new Map<number, number>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) out.set(i++, j++);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * Replaces the run of top-level blocks the user changed (base → theirs) in the doc's body. The run is found
 * through the unchanged blocks around it, so blocks the app changed elsewhere meanwhile are kept. If the app
 * changed one of the same blocks, both versions are kept.
 */
function mergeBody(ctx: MirrorContext, doc: Y.Doc, baseMd: string, theirsMd: string): void {
  const b = markdownChunks(baseMd, ctx).map((c) => c.text);
  const t = markdownChunks(theirsMd, ctx);
  const body = entityBody(doc);
  const cur = bodyChunks(body, ctx).map((c, at) => ({ at, text: c.text.trim() })).filter((c) => c.text);
  const toDoc = lcs(b, cur.map((c) => c.text));
  const at = (k: number) => (toDoc.has(k) ? cur[toDoc.get(k)!]!.at : undefined);
  const mapped = new Set([...toDoc.values()].map((j) => cur[j]!.at));
  // hunks between blocks the file kept: base blocks [from, to) became theirs chunks [tFrom, tTo)
  const kept = [...lcs(b, t.map((c) => c.text))];
  const hunks: { pos: number; removed: number[]; nodes: Y.XmlElement[] }[] = [];
  let pb = -1;
  let pt = -1;
  for (const [kb, kt] of [...kept, [b.length, t.length] as [number, number]]) {
    if (kb > pb + 1 || kt > pt + 1) {
      const removed = [...Array(kb - pb - 1).keys()].map((k) => at(pb + 1 + k)).filter((i): i is number => i !== undefined);
      let pos = removed[0];
      for (let k = pb; pos === undefined && k >= 0; k--) {
        if (at(k) === undefined) continue;
        pos = at(k)! + 1;
        // base blocks after that one were changed in the app: go past their new versions too
        if (k < pb) while (pos < body.length && !mapped.has(pos)) pos++;
      }
      for (let k = kb; pos === undefined && k < b.length; k++) if (at(k) !== undefined) pos = at(k)!;
      pos ??= pb < 0 ? 0 : body.length;
      hunks.push({ pos, removed, nodes: t.slice(pt + 1, kt).flatMap((c) => c.nodes) });
    }
    pb = kb;
    pt = kt;
  }
  // last first, so the positions of earlier hunks stay valid
  for (const h of hunks.reverse()) {
    let pos = h.pos;
    for (const i of h.removed.sort((x, y) => y - x)) {
      body.delete(i, 1);
      if (i < pos) pos--;
    }
    if (h.nodes.length) body.insert(pos, h.nodes);
  }
}

// ---------- map sidecars ----------

export interface MapFile {
  climate?: unknown;
  plane?: unknown;
  city?: unknown;
  site?: unknown;
  notables?: unknown;
  strokes?: unknown;
  base: unknown;
  pins: unknown[];
  settings?: unknown;
  shapes?: Record<string, unknown>;
}

/** A map's features as the `<name>.map.json` sidecar (features spec §C). */
export function mapSidecar(ctx: MirrorContext, doc: Y.Doc): string {
  const base = doc.share.has('map') ? doc.getMap('map').get('base') : undefined;
  const pins = mapPins(doc).map(([key, { coordinates, entityId, from, to }]) => ({ id: key.slice(4), at: coordinates, entity: `[[${ctx.ref(entityId)}]]`, from, to }));
  const map = doc.getMap('map');
  // Shapes and claims, keyed by feature id.
  const shapes = Object.fromEntries([...map].filter(([key, value]) => !key.startsWith('pin:') && isMapFeature(key, value)));
  return JSON.stringify({ base: isMapBase(base) ? base : null, pins, settings: map.get('settings'),
    climate: map.get('climate'), plane: map.get('plane'), city: isCityBase(base) ? map.get('city') : undefined,
    site: isCityBase(base) ? map.get('site') : undefined,
    notables: isCityBase(base) ? map.get('notables') : undefined,
    strokes: isTerrain(base) || isCityBase(base) ? doc.getArray('strokes').toArray() : undefined,
    shapes: Object.keys(shapes).length ? shapes : undefined }, null, 2) + '\n';
}

export function parseMapSidecar(text: string): MapFile {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new MirrorParseError(e instanceof Error ? e.message : String(e));
  }
  if (!isObj(v) || !Array.isArray(v.pins ?? [])) throw new MirrorParseError('A map file needs "base" and a "pins" list');
  if (v.shapes !== undefined && !isObj(v.shapes)) throw new MirrorParseError('Expected shapes keyed by feature id');
  return { notables: v.notables, city: v.city, site: v.site, climate:v.climate, plane: v.plane, strokes:v.strokes, base: v.base ?? null, pins: (v.pins ?? []) as unknown[], settings: v.settings, shapes: v.shapes ?? {} };
}

const PIN_ID = /^[a-f0-9-]{36}$/;

/** Applies added, moved, relinked and deleted pins and a changed base, like applyEntityFile. Returns problems. */
export function applyMapSidecar(ctx: MirrorContext, doc: Y.Doc, base: MapFile | undefined, theirs: MapFile): string[] {
  if (entityMeta(doc).typeId !== MAP_TYPE) return ['only maps have a map file'];
  const problems: string[] = [];
  const map = doc.getMap<unknown>('map');
  const was = base ?? { base: null, pins: [] };
  const byId = (pins: unknown[]) => new Map(pins.filter(isObj).filter((p) => typeof p.id === 'string').map((p) => [p.id as string, p]));
  const before = byId(was.pins);
  doc.transact(() => {
    if (!sameValue(was.base, theirs.base) || !sameValue(was.strokes, theirs.strokes)) {
      const city = isCityBase(theirs.base);
      const ops = city ? (theirs.strokes === undefined ? [] : theirs.strokes) : theirs.strokes ?? [];
      const cityChanged = isCityBase(was.base) || isCityBase(map.get('base'));
      const log = doc.getArray('strokes');
      if (theirs.base !== null && !isMapBase(theirs.base)) problems.push('base: expected an image, terrain, city or null');
      else if (!Array.isArray(ops) || (city ? ops.length > cityEditLimit || !ops.every(isCityEdit)
        : ops.length > editLimit || !ops.every(isEdit) || (ops.length && !isTerrain(theirs.base))))
        problems.push(city ? 'Invalid city strokes' : 'Invalid terrain strokes');
      else if ((cityChanged || isTerrain(was.base) || isTerrain(map.get('base'))) &&
        (!sameValue(was.base, map.get('base')) || !sameValue(was.strokes ?? [], log.toArray())))
        problems.push(cityChanged ? 'City changed while editing the map file' : 'Terrain changed while editing the map file');
      else {
        if (theirs.base === null) map.delete('base');
        else map.set('base', { ...theirs.base });
        map.delete('checkpoint');
        if (log.length) log.delete(0, log.length);
        if (ops.length) log.push(ops);
      }
    }
    for (const key of ['city', 'site', 'notables'] as const) {
      if (sameValue(was[key], theirs[key])) continue;
      const value = theirs[key];
      if (value === undefined) map.delete(key);
      else if (isCityBase(map.get('base')) && (key === 'city' ? isCityParams(value) : key === 'notables' ? value === true : isSite(value))) map.set(key, value);
      else problems.push(key === 'city' ? 'Invalid city parameters' : 'Invalid city ' + key);
    }
    if (!sameValue(was.climate, theirs.climate)) {
      if (theirs.climate === undefined) map.delete('climate');
      else if (isClimate(theirs.climate)) map.set('climate', theirs.climate);
      else problems.push('Invalid terrain climate');
    }
    if (!sameValue(was.plane, theirs.plane)) {
      if (theirs.plane === undefined) map.delete('plane');
      else if (isPlane(theirs.plane)) map.set('plane', theirs.plane);
      else problems.push('Invalid terrain plane');
    }
    if (!sameValue(was.settings, theirs.settings)) {
      if (theirs.settings === undefined) map.delete('settings');
      else if (isMapSettings(theirs.settings)) map.set('settings', theirs.settings);
      else problems.push('Invalid map scale or grid');
    }
    for (const [key, shape] of Object.entries(theirs.shapes ?? {})) {
      if (key.startsWith('pin:') || !isMapFeature(key, shape)) problems.push('Invalid shape: ' + key);
      else if (!sameValue(was.shapes?.[key], shape)) map.set(key, shape);
    }
    for (const key of Object.keys(was.shapes ?? {}))
      if (/^(shape|claim):[a-f0-9-]{36}$/.test(key) && !Object.hasOwn(theirs.shapes ?? {}, key)) map.delete(key);
    const kept = new Set<string>();
    for (const raw of theirs.pins) {
      if (!isObj(raw)) {
        problems.push('pins: every pin must be an object');
        continue;
      }
      const known = typeof raw.id === 'string' && PIN_ID.test(raw.id) && before.has(raw.id);
      if (known) kept.add(raw.id as string);
      if (known && sameValue(before.get(raw.id as string), raw)) continue;
      const entityId = typeof raw.entity === 'string' ? ctx.lookup(unwrap(raw.entity)) : undefined;
      const pin: MapPin = { type: 'Point', coordinates: raw.at as [number, number], entityId: entityId ?? '' };
      if (raw.from !== undefined) pin.from = raw.from as NonNullable<MapPin['from']>;
      if (raw.to !== undefined) pin.to = raw.to as NonNullable<MapPin['to']>;
      if (!entityId) problems.push(`pins: no entity named ${String(raw.entity)}`);
      else if (!isMapPin(pin)) problems.push(`pins: ${String(raw.entity)} needs "at": [x, y] between 0 and 1 and valid "from"/"to" dates`);
      else map.set(`pin:${known || (typeof raw.id === 'string' && PIN_ID.test(raw.id)) ? (raw.id as string) : newId()}`, pin);
    }
    for (const id of before.keys()) if (!kept.has(id)) map.delete(`pin:${id}`);
  });
  return problems;
}

function splitTable(src: string): Pick<EntityFile, 'body' | 'secret'> {
  const lines = src.trim().split('\n');
  let start = -1,
    depth = 0,
    code = '';
  for (const [i, line] of lines.entries()) {
    if (code) {
      if (line.trim().startsWith(code) && !line.trim().slice(code.length).trim()) code = '';
      continue;
    }
    const marker = /^ {0,3}(\x60{3,}|\x7e{3,})/.exec(line);
    if (marker) {
      code = marker[1]!;
      continue;
    }
    if (/^ {0,3}:::(secret|known)\b/.test(line) && !/^:::(secret|known)\s*$/.test(line))
      throw new MirrorParseError('Malformed table section');
    if (/^:::(secret|known)\s*$/.test(line)) {
      if (start >= 0) throw new MirrorParseError('Only one trailing table section is allowed');
      start = i;
    } else if (start >= 0 && /^:::when\b/.test(line)) depth++;
    else if (start >= 0 && /^:::\s*$/.test(line)) {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (i !== lines.length - 1) throw new MirrorParseError('Table section must come last');
      const body = lines.slice(0, start).join('\n').trim();
      return lines[start]!.trim() === ':::known'
        ? { body }
        : {
            body,
            secret: lines
              .slice(start + 1, i)
              .join('\n')
              .trim(),
          };
    }
  }
  if (start >= 0) throw new MirrorParseError('Unclosed table section');
  return { body: src.trim() };
}
function tableBody(body: string, ctx: MirrorContext, parts: { gm?: Y.Doc; known?: string }) {
  if (splitTable(body).body !== body.trim()) throw new MirrorParseError('Reserved table delimiter');
  const text = parts.gm ? bodyToMarkdown(entityBody(parts.gm), ctx) : parts.known;
  if (!text) return body;
  const result = [body, ':::' + (parts.gm ? 'secret' : 'known') + '\n' + text + '\n:::']
    .filter(Boolean)
    .join('\n\n');
  splitTable(result);
  return result;
}
export function knownMarkdown(ctx: MirrorContext, e: IndexEntry, snippets: Snippet[]): string {
  const fields = getType(ctx.index, e.typeId)?.fields ?? [];
  return snippets
    .filter((s) => s.entityId === e.id && s.kind !== 'entity')
    .map((s) => {
      if (s.kind === 'text' && s.body) return bodyToMarkdown(s.body, ctx);
      const f = fields.find((x) => x.id === s.fieldId);
      return f ? f.label + ' — ' + JSON.stringify(formatValue(ctx, f, s.value)) : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

export function playerMarkdown(
  ctx: MirrorContext,
  e: IndexEntry,
  doc: Y.Doc,
  snippets: Snippet[],
  snapshot: boolean,
  withName: boolean,
) {
  const extra = knownMarkdown(
    ctx,
    e,
    snippets.filter((s) => !s.fieldId || !doc.getMap('fields').has(s.fieldId)),
  );
  if (!snapshot) return entityToMarkdown(ctx, doc, withName, { known: extra });
  const empty = new Y.Doc();
  for (const [key, x] of doc.getMap('meta')) empty.getMap('meta').set(key, x);
  return entityToMarkdown(ctx, empty, withName, {
    known: [entityToMarkdown(ctx, doc, true), extra].filter(Boolean).join('\n\n'),
  });
}
