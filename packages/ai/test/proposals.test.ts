// packages/ai/test/proposals.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { lineDiff } from '../src/diff.js';
import { applyProposal, isProposal, listProposals, previewProposal, saveProposal, type Proposal } from '../src/proposals.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function world() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const w = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(w.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Title', kind: 'text' }] });
  const doc = await w.createEntity(person.id, 'Velk');
  const id = C.entityMeta(doc).id;
  const read = () => w.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(w.index), d, true));
  return { w, person, id, read };
}
const meta = { created: 1, author: 'chat', note: '' };

it('diffs lines', () => {
  expect(lineDiff('a\nb\nc', 'a\nc\nd')).toEqual([
    { op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: ' ', text: 'c' }, { op: '+', text: 'd' },
  ]);
  expect(lineDiff('', 'x')).toEqual([{ op: '+', text: 'x' }]);
});

describe('proposals', () => {
  it('previews an edit without changing the world, then applies it', async () => {
    const { w, id, read } = await world();
    const base = await read();
    const proposed = base.replace('name: Velk', 'name: Baron Velk').replace('---\n', '---\nTitle: Baron\n') + '\nRules the marsh.\n';
    const p: Proposal = { ...meta, id: 'p1', kind: 'edit', entityId: id, base, proposed };
    expect(isProposal(p)).toBe(true);
    const preview = await previewProposal(w, p);
    expect(preview).toMatchObject({ title: 'Edit Velk', stale: false, problems: [] });
    expect(preview.diff.filter((l) => l.op === '+').map((l) => l.text)).toEqual(
      expect.arrayContaining(['Title: Baron', 'name: Baron Velk', 'Rules the marsh.']),
    );
    expect(await read()).toBe(base);
    expect(C.getEntry(w.index, id)?.name).toBe('Velk');
    expect(await applyProposal(w, p)).toEqual([]);
    expect(C.getEntry(w.index, id)?.name).toBe('Baron Velk');
    expect(await read()).toContain('Rules the marsh.');
    await w.close();
  });

  it('saves an accepted edit to an entity that is not open', async () => {
    const { w, id, read } = await world();
    const base = await read();
    await w.close();
    const again = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
    const p: Proposal = { ...meta, id: 'p0', kind: 'edit', entityId: id, base, proposed: base + '\nKept.\n' };
    expect(await applyProposal(again, p)).toEqual([]);
    await again.close();
    const last = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
    expect(await last.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(last.index), d, true))).toContain('Kept.');
    await last.close();
  });

  it('marks stale edits and keeps changes made since', async () => {
    const { w, person, id, read } = await world();
    const base = await read();
    await w.withEntity(id, (d) => C.setField(w.index, d, person.fields[0]!.id, 'Lord'));
    const p: Proposal = { ...meta, id: 'p2', kind: 'edit', entityId: id, base, proposed: base + '\nA new line.\n' };
    expect((await previewProposal(w, p)).stale).toBe(true);
    await applyProposal(w, p);
    const now = await read();
    expect(now).toContain('Title: Lord');
    expect(now).toContain('A new line.');
    await w.close();
  });

  it('creates entities and types, reports problems, and stores proposals locally', async () => {
    const { w, person } = await world();
    const entity: Proposal = { ...meta, id: 'p3', kind: 'entity', typeId: person.id, proposed: '---\nname: Mira\nTitle: Smuggler\n---\n\nKnows the tunnels.\n' };
    const bad: Proposal = { ...meta, id: 'p4', kind: 'entity', typeId: person.id, proposed: '---\nname: Odo\nrank: 3\n---\n' };
    const type: Proposal = { ...meta, id: 'p5', kind: 'type', def: { name: 'Ship', icon: 'book', color: '#123456', fields: [{ label: 'Crew', kind: 'number' }] } };
    expect((await previewProposal(w, bad)).problems).toEqual(['rank: no such field']);
    expect((await previewProposal(w, entity)).problems).toEqual([]);
    expect(C.listEntries(w.index).map((e) => e.name)).toEqual(['Velk']);
    await applyProposal(w, entity);
    await applyProposal(w, type);
    expect(C.listEntries(w.index).map((e) => e.name).sort()).toEqual(['Mira', 'Velk']);
    expect(C.listTypes(w.index).map((t) => t.name)).toContain('Ship');
    await saveProposal(w, type);
    await w.putLocal('proposal', 'junk', { kind: 'nope' });
    expect((await listProposals(w)).map((p) => p.id)).toEqual(['p5']);
    await w.close();
  });
});
