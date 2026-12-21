import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { applyOp, isOp, type Op, type OpPreview } from './ops.js';
import { draft } from './engine.js';

export type ChangeSet = { id: string; created: number; author: string; note: string; ops: Op[] };
export type OpResult = { op: string; status: 'applied' | 'skipped' | 'failed'; message: string };

const fieldRef = (v: unknown) => typeof v === 'string' ? /^\[\[(ref:e\d+)\]\]$/.exec(v)?.[1] : undefined;
function targetsOf(op: Op): string[] {
  if (op.kind === 'pins') return op.add?.map(p => p.entity) ?? [];
  if (op.kind === 'map') return [op.mapId, ...(op.set?.flatMap(f => 'entityId' in f.value && f.value.entityId ? [f.value.entityId] : []) ?? [])];
  if (op.kind === 'fields') return [op.entityId, ...Object.values(op.set).flatMap(v =>
    (Array.isArray(v) ? v : [v]).flatMap(x => fieldRef(x) ?? []))];
  return 'entityId' in op ? [op.entityId] : [];
}

export function isChangeSet(v: unknown): v is ChangeSet {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<ChangeSet>;
  if (typeof s.id !== 'string' || !s.id.trim() || s.id.length > 100 || !Number.isFinite(s.created)
    || typeof s.author !== 'string' || s.author.length > 100 || typeof s.note !== 'string' || s.note.length > 2000
    || !Array.isArray(s.ops) || !s.ops.length) return false;
  const ids = new Set<string>();
  const refs = new Set<string>();
  for (const op of s.ops) {
    if (!isOp(op) || ids.has(op.id)) return false;
    ids.add(op.id);
    if (op.kind === 'entity') {
      if (refs.has(op.ref)) return false;
      refs.add(op.ref);
    }
    if (targetsOf(op).some(id => id.startsWith('ref:') && !refs.has(id.slice(4)))) return false;
  }
  return true;
}

export async function listChangeSets(world: WorldStore): Promise<ChangeSet[]> {
  const sets: ChangeSet[] = [];
  for (const row of await world.listLocal('proposal')) {
    if (isChangeSet(row)) sets.push(row);
    else if (row && typeof row === 'object' && 'kind' in row && !('ops' in row)) {
      const { id, created, author, note, ...old } = row as Record<string, unknown>;
      if (old.kind !== 'entity' && old.kind !== 'type' && old.kind !== 'edit') continue;
      const set = { id, created, author, note, ops: [{ ...old, id: 'op1', ...(old.kind === 'entity' && { ref: 'e1' }) }] };
      if (isChangeSet(set)) sets.push(set);
    }
  }
  return sets;
}
export const saveChangeSet = (world: WorldStore, set: ChangeSet) => world.putLocal('proposal', set.id, set);
export const dropChangeSet = (world: WorldStore, id: string) => world.deleteLocal('proposal', id);

export async function previewChangeSet(world: WorldStore, set: ChangeSet): Promise<OpPreview[]> {
  const copy = await draft(world);
  const previews = [];
  for (const op of set.ops) previews.push(await copy.preview(op));
  return previews;
}

export async function applyChangeSet(world: WorldStore, set: ChangeSet, selected: string[],
  can: (op: Op, entityId?: string) => boolean): Promise<OpResult[]> {
  const results: OpResult[] = [];
  const refs = new Map<string, string>();
  for (const op of set.ops) {
    if (!selected.includes(op.id)) {
      results.push({ op: op.id, status: 'skipped', message: 'not selected' });
      continue;
    }
    const targets = targetsOf(op);
    const missing = targets.find(t => t.startsWith('ref:') && !refs.has(t.slice(4)));
    if (missing) {
      const ref = missing.slice(4);
      const source = set.ops.find(o => o.kind === 'entity' && o.ref === ref);
      results.push({ op: op.id, status: 'skipped', message: `Depends on ${source?.id ?? ref} (${missing})` });
      continue;
    }
    let id = op.kind === 'pins' || op.kind === 'map' ? op.mapId : targets[0];
    if (id?.startsWith('ref:')) id = refs.get(id.slice(4));
    try {
      if (!can(op, id)) throw new Error('not allowed');
      // Mirror imports can partially succeed. Check the selected subset against the live world first.
      if (op.kind === 'entity' || op.kind === 'fields' || op.kind === 'edit') {
        const preview = await (await draft(world, refs)).preview(op);
        if (preview.problems.length) throw new Error(preview.problems.join('; '));
      }
      const problems = await applyOp(world, op, refs);
      if (problems.length) throw new Error(problems.join('; '));
      results.push({ op: op.id, status: 'applied', message: op.kind === 'entity' ? refs.get(op.ref)! : 'applied' });
    } catch (e) {
      results.push({ op: op.id, status: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

export function remainingOps(set: ChangeSet, results: OpResult[]): Op[] {
  const applied = new Map(results.filter(r => r.status === 'applied').map(r => [r.op, r.message]));
  // A created entity's result carries its permanent id for pending dependants.
  const refs = new Map<string, string>();
  for (const op of set.ops)
    if (op.kind === 'entity' && applied.has(op.id)) refs.set('ref:' + op.ref, applied.get(op.id)!);
  const target = (id: string) => refs.get(id) ?? id;
  const link = (v: unknown) => {
    const ref = fieldRef(v);
    return ref && refs.has(ref) ? `[[${target(ref)}]]` : v;
  };
  return set.ops.filter(op => !applied.has(op.id)).map(op =>
    op.kind === 'pins' && op.add ? { ...op, add: op.add.map(p => ({ ...p, entity: target(p.entity) })) } :
    op.kind === 'map' ? { ...op, mapId: target(op.mapId), ...(op.set && { set: op.set.map(f => 'entityId' in f.value && f.value.entityId && refs.has(f.value.entityId)
      ? { ...f, value: { ...f.value, entityId: target(f.value.entityId) } } : f) }) } :
    op.kind === 'fields' ? { ...op, entityId: target(op.entityId),
      set: Object.fromEntries(Object.entries(op.set).map(([k, v]) => [k, Array.isArray(v) ? v.map(link) : link(v)])) } :
    'entityId' in op && refs.has(op.entityId) ? { ...op, entityId: target(op.entityId) } : op);
}

export function setPinPosition(set: ChangeSet, opId: string, pin: string, x: number, y: number): ChangeSet {
  const op = set.ops.find(o => o.id === opId);
  if (op?.kind !== 'pins') throw new Error('Proposed pin not found');
  const clamp = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid pin coordinates');
  const update = <T extends { pin: string }>(p: T) => p.pin === pin ? { ...p, x: clamp(x), y: clamp(y) } : p;
  const next = op.add?.some(p => p.pin === pin) ? { ...op, add: op.add.map(update) }
    : op.move?.some(p => p.pin === pin) ? { ...op, move: op.move.map(update) } : undefined;
  if (!next) throw new Error('Proposed pin not found');
  return { ...set, ops: set.ops.map(o => o === op ? next : o) };
}

// Distribute Omit over the union so callers can supply each kind's own fields.
type Input<T = Op> = T extends Op ? Omit<T, 'id' | 'ref'> & { ref?: string } : never;

export function changeSetWriter(world: WorldStore, author: string, onSaved?: () => void) {
  let current: ChangeSet | undefined;
  return {
    async add(ops: Input[], note: string): Promise<{ set: ChangeSet; refs: string[] }> {
      const prior = current ?? { id: C.newId(), author, created: Date.now(), note: '', ops: [] };
      const refs: string[] = [];
      let n = prior.ops.filter(op => op.kind === 'entity').length;
      const added = ops.map((op, i) => {
        const id = 'op' + (prior.ops.length + i + 1);
        if (op.kind !== 'entity') return { ...op, id };
        const ref = 'e' + ++n;
        refs.push(ref);
        return { ...op, id, ref };
      });
      const set = { ...prior, ops: [...prior.ops, ...added], note: [prior.note, note.trim()].filter(Boolean).join('; ').slice(0, 2000) };
      if (!added.length || !isChangeSet(set)) throw new Error('Invalid change set or operation too long');
      await saveChangeSet(world, set);
      current = set;
      onSaved?.();
      return { set, refs };
    },
  };
}
