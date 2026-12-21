import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import type { DiffLine } from '../diff.js';
import type { ChangeSet } from './sets.js';
import { draft, execute } from './engine.js';

export type Op = { id: string } & (
  | { kind: 'edit'; entityId: string; base: string; proposed: string }
  | { kind: 'entity'; ref: string; typeId: string; proposed: string }
  | { kind: 'type'; def: C.NewTypeDef }
  | { kind: 'fields'; entityId: string; set: Record<string, unknown | null> }
  | { kind: 'image'; entityId: string; field: string; hash: string }
  | { kind: 'page'; entityId: string; mode: 'append' | 'replace'; markdown: string }
  | { kind: 'rename'; entityId: string; name: string }
  | { kind: 'pins'; mapId: string; add?: { pin: string; entity: string; x: number; y: number }[];
      move?: { pin: string; x: number; y: number }[]; remove?: string[] }
  | { kind: 'map'; mapId: string; set?: { key: string; value: C.MapShape | C.MapClaim; secret?: boolean }[]; remove?: string[];
      settings?: C.MapSettings; climate?: C.Climate; generate?: C.TerrainParams; edits?: C.Edit[]; plane?: C.Plane;
      city?: C.CityParams; site?: C.Site; cityBase?: C.CityBase; cityEdits?: C.CityEdit[]; cityRegenerate?: true }
  | { kind: 'trash'; entityId: string }
  | { kind: 'restore'; entityId: string }
  | { kind: 'type_change'; typeId: string; add?: C.NewFieldDef[]; remove?: string[]; choices?: { fieldId: string; choices: string[] }[] }
);
export type OpPreview = { title: string; stale: boolean; problems: string[]; diff: DiffLine[];
  map?: { mapId: string; hash: string | null; pins: {
    pin: string; name: string; x: number; y: number; state: 'keep' | 'add' | 'move' | 'remove'; from?: [number, number];
  }[] };
};

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200_000): v is string => typeof v === 'string' && v.length <= max;
const key = (v: unknown) => str(v, 100) && !!v.trim();
const strings = (v: unknown) => Array.isArray(v) && v.length <= 1000 && v.every(s => str(s, 1000) && !!s.trim());
const fraction = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const position = (v: unknown) => obj(v) && key(v.pin) && fraction(v.x) && fraction(v.y);
function fields(v: unknown) {
  return Array.isArray(v) && v.length <= 1000 && v.every(f =>
    obj(f) && str(f.label, 1000) && !!f.label.trim() && C.FIELD_KINDS.some(k => k === f.kind)
    && (f.gmOnly === undefined || typeof f.gmOnly === 'boolean')
    && (f.options === undefined || (obj(f.options) && Object.entries(f.options).every(([k, value]) =>
      k === 'many' ? typeof value === 'boolean' : (k === 'choices' || k === 'allowedTypes') && strings(value)))));
}
function value(v: unknown, depth = 0): boolean {
  if (depth > 10) return false;
  if (Array.isArray(v)) return v.every(x => value(x, depth + 1));
  if (obj(v)) return Object.entries(v).every(([k, x]) => str(k, 1000) && value(x, depth + 1));
  return v === null || str(v) || typeof v === 'boolean' || Number.isFinite(v);
}

export function isOp(v: unknown): v is Op {
  if (!obj(v) || !key(v.id)) return false;
  if ('entityId' in v && (v.kind === 'type' || v.kind === 'entity' || v.kind === 'type_change' || v.kind === 'pins' || v.kind === 'map')) return false;
  switch (v.kind) {
    case 'edit': return key(v.entityId) && str(v.base) && str(v.proposed);
    case 'entity': return key(v.ref) && key(v.typeId) && str(v.proposed);
    case 'type': return obj(v.def) && str(v.def.name, 1000) && !!v.def.name.trim()
      && str(v.def.icon, 1000) && str(v.def.color, 1000) && fields(v.def.fields);
    case 'fields': return key(v.entityId) && obj(v.set) && Object.keys(v.set).length > 0 && value(v.set);
    case 'image': return key(v.entityId) && key(v.field) && typeof v.hash === 'string' && /^[a-f0-9]{64}$/.test(v.hash);
    case 'page': return key(v.entityId) && (v.mode === 'append' || v.mode === 'replace') && str(v.markdown);
    case 'rename': return key(v.entityId) && str(v.name, 1000) && !!v.name.trim();
    case 'pins': return key(v.mapId)
      && (v.add === undefined || (Array.isArray(v.add) && v.add.length <= 200 && v.add.every(p =>
        obj(p) && position(p) && key(p.entity) && typeof p.pin === 'string' && /^[a-f0-9-]{36}$/.test(p.pin))))
      && (v.move === undefined || (Array.isArray(v.move) && v.move.length <= 200 && v.move.every(position)))
      && (v.remove === undefined || (Array.isArray(v.remove) && v.remove.length <= 200 && v.remove.every(key)))
      && [v.add, v.move, v.remove].some(a => Array.isArray(a) && a.length > 0);
    case 'map': return key(v.mapId)
      && (v.set === undefined || (Array.isArray(v.set) && v.set.length <= 200 && v.set.every(f => obj(f) && typeof f.key === 'string'
        && C.isMapFeature(f.key, f.value) && !C.isMapPin(f.value) && (f.secret === undefined || typeof f.secret === 'boolean'))))
      && (v.remove === undefined || (Array.isArray(v.remove) && v.remove.length <= 200 && v.remove.every(key)))
      && (v.settings === undefined || C.isMapSettings(v.settings)) && (v.climate === undefined || C.isClimate(v.climate))
      && (v.generate === undefined || (obj(v.generate) && C.isTerrain({ ...v.generate, kind: 'terrain', hash: '0'.repeat(64) })))
      && (v.edits === undefined || (Array.isArray(v.edits) && v.edits.length <= 256 && v.edits.every(C.isEdit)))
      && (v.plane === undefined || C.isPlane(v.plane))
      && (v.city === undefined || C.isCityParams(v.city)) && (v.site === undefined || C.isSite(v.site))
      && (v.cityBase === undefined || C.isCityBase(v.cityBase))
      && (v.cityRegenerate === undefined || v.cityRegenerate === true && C.isCityBase(v.cityBase))
      && (v.cityEdits === undefined || (Array.isArray(v.cityEdits) && v.cityEdits.length <= 256 && Array.from(v.cityEdits).every(C.isCityEdit)))
      && ([v.set, v.remove, v.edits, v.cityEdits].some(a => Array.isArray(a) && a.length > 0) || [v.settings, v.climate, v.generate, v.plane, v.city, v.site, v.cityBase].some(x => x !== undefined));
    case 'trash': case 'restore': return key(v.entityId);
    case 'type_change': return key(v.typeId) && (v.add === undefined || fields(v.add))
      && (v.remove === undefined || (Array.isArray(v.remove) && v.remove.every(key)))
      && (v.choices === undefined || (Array.isArray(v.choices) && v.choices.every(c => obj(c) && key(c.fieldId) && strings(c.choices))))
      && [v.add, v.remove, v.choices].some(a => Array.isArray(a) && a.length > 0);
    default: return false;
  }
}

export async function previewOp(world: WorldStore, set: ChangeSet, op: Op): Promise<OpPreview> {
  const copy = await draft(world);
  for (const prior of set.ops) {
    if (prior.id === op.id) break;
    await copy.preview(prior);
  }
  return copy.preview(op);
}

export async function applyOp(world: WorldStore, op: Op, refs: Map<string, string>): Promise<string[]> {
  return execute(world, op, refs);
}
