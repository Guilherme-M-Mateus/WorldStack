import { expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore, tableView } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

it('reads the snapshot despite a newer live private document', async () => {
  const w = await WorldStore.create(await tempDir(), { name: 'I' }, nodePlatform);
  try {
    const t = C.addType(w.index, { name: 'City', icon: '', color: '', fields: [] });
    const d = await w.createTableEntity(t.id, 'East');
    const id = C.entityMeta(d).id,
      gm = await w.named('gm-index');
    const g = await w.named('entity/' + id + '/gm');
    const target = C.entityMeta(await w.createEntity(t.id, 'West')).id;
    const ctx = C.mirrorContext(w.index);
    C.entityBody(g).insert(0, C.markdownToBody('Password [[West]]', ctx));
    await C.share(g, await w.named('known/p'), 'p', id, { kind: 'entity', entry: C.getEntry(gm, id)!, doc: d });
    C.renameEntity(gm, d, 'North');
    const p = await tableView(w, { role: 'player', userId: 'p' });
    expect(C.entityMeta(await p.doc(id)).name).toBe('East');
    expect(await p.search('Password')).toEqual([]);
    expect(await p.backlinks(target)).toEqual([]);
    const v = await tableView(w, { role: 'viewer' });
    await expect(v.doc(id)).rejects.toThrow();
    const a = await tableView(w, { role: 'gm' });
    expect((await a.search('Password'))[0]?.id).toBe(id);
    expect(await a.backlinks(target)).toContain(id);
  } finally {
    await w.close();
  }
});
