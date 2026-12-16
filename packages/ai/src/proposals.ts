// packages/ai/src/proposals.ts
import * as Y from 'yjs';
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { lineDiff, type DiffLine } from './diff.js';

export type Proposal = { id: string; created: number; author: string; note: string } & (
  | { kind: 'edit'; entityId: string; base: string; proposed: string }
  | { kind: 'entity'; typeId: string; proposed: string }
  | { kind: 'type'; def: C.NewTypeDef }
);
export interface Preview {
  title: string;
  /** The entity changed since the proposal was made; the diff shows the merged result. */
  stale: boolean;
  problems: string[];
  diff: DiffLine[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 200_000) => typeof v === 'string' && v.length <= max;

export function isProposal(v: unknown): v is Proposal {
  if (!isObj(v) || !isStr(v.id, 100) || typeof v.created !== 'number' || !isStr(v.author, 100) || !isStr(v.note, 2000)) return false;
  if (v.kind === 'edit') return isStr(v.entityId, 100) && isStr(v.base) && isStr(v.proposed);
  if (v.kind === 'entity') return isStr(v.typeId, 100) && isStr(v.proposed);
  return v.kind === 'type' && isObj(v.def) && typeof v.def.name === 'string' && Array.isArray(v.def.fields);
}

function clone(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function applyEdit(ctx: C.MirrorContext, doc: Y.Doc, p: Extract<Proposal, { kind: 'edit' }>): string[] {
  const base = C.parseEntityFile(p.base);
  const theirs = C.parseEntityFile(p.proposed);
  const problems = C.applyEntityFile(ctx, doc, base, theirs);
  const name = theirs.front.name;
  if (typeof name === 'string' && name.trim() && name !== base.front.name) C.renameEntity(ctx.index, doc, name.trim());
  return problems;
}
function newName(p: Extract<Proposal, { kind: 'entity' }>): string {
  const name = C.parseEntityFile(p.proposed).front.name;
  if (typeof name !== 'string' || !name.trim()) throw new Error('the file needs a name: line');
  return name.trim();
}

/** What accepting would do, computed on copies: the world is not changed. */
export async function previewProposal(world: WorldStore, p: Proposal): Promise<Preview> {
  try {
    if (p.kind === 'edit') {
      const entry = C.getEntry(world.index, p.entityId);
      if (!entry) return { title: 'Edit (entity deleted)', stale: true, problems: ['the entity no longer exists'], diff: [] };
      return await world.withEntity(p.entityId, (doc) => {
        const ctx = C.mirrorContext(clone(world.index));
        const current = C.entityToMarkdown(ctx, doc, true);
        const draft = clone(doc);
        const problems = applyEdit(ctx, draft, p);
        return { title: `Edit ${entry.name}`, stale: current !== p.base, problems, diff: lineDiff(current, C.entityToMarkdown(ctx, draft, true)) };
      });
    }
    if (p.kind === 'entity') {
      const index = clone(world.index);
      const type = C.getType(index, p.typeId);
      if (!type) return { title: 'New entity', stale: true, problems: ['the type no longer exists'], diff: [] };
      const { doc } = C.createEntity(index, p.typeId, newName(p));
      const ctx = C.mirrorContext(index);
      const problems = C.applyEntityFile(ctx, doc, undefined, C.parseEntityFile(p.proposed));
      return { title: `New ${type.name}: ${newName(p)}`, stale: false, problems, diff: lineDiff('', C.entityToMarkdown(ctx, doc, true)) };
    }
    const problems: string[] = [];
    try {
      C.addType(clone(world.index), p.def);
    } catch (e) {
      problems.push(message(e));
    }
    const lines = [`type: ${p.def.name}`, ...p.def.fields.map((f) => `field: ${f.label} (${f.kind})`)];
    return { title: `New type: ${p.def.name}`, stale: false, problems, diff: lines.map((text) => ({ op: '+', text })) };
  } catch (e) {
    return { title: 'Proposal', stale: true, problems: [message(e)], diff: [] };
  }
}

/** Applies a proposal and returns the fields that could not be applied. */
export async function applyProposal(world: WorldStore, p: Proposal): Promise<string[]> {
  // world.entity, not withEntity: withEntity loads a throwaway copy that is never saved.
  if (p.kind === 'edit') return applyEdit(C.mirrorContext(world.index), await world.entity(p.entityId), p);
  if (p.kind === 'entity') {
    const doc = await world.createEntity(p.typeId, newName(p));
    return C.applyEntityFile(C.mirrorContext(world.index), doc, undefined, C.parseEntityFile(p.proposed));
  }
  C.addType(world.index, p.def);
  return [];
}

export async function listProposals(world: WorldStore): Promise<Proposal[]> {
  return (await world.listLocal('proposal')).filter(isProposal);
}
export const saveProposal = (world: WorldStore, p: Proposal) => world.putLocal('proposal', p.id, p);
export const dropProposal = (world: WorldStore, id: string) => world.deleteLocal('proposal', id);
