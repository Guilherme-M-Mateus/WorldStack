import { expect, it } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';

it('copies, refreshes and removes grants without sharing live nodes', async () => {
  const i = new Y.Doc(),
    g = new Y.Doc(),
    k = new Y.Doc();
  const t = C.addType(i, {
    name: 'Hero',
    icon: '',
    color: '',
    fields: [{ label: 'Lie', kind: 'text', gmOnly: true }],
  });
  const { entry, doc } = C.createEntity(i, t.id, 'Mara');
  const f = t.fields[0]!.id;
  C.setField(i, doc, f, 'first', g);
  expect(C.getFieldValues(doc)).toEqual({});
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText('map')]);
  C.entityBody(doc).insert(0, [p]);
  const send = (s: C.Source) => C.share(g, k, 'p', entry.id, s);
  const r = await send({ kind: 'field', fieldId: f, value: 'first' });
  const e = await send({ kind: 'entity', entry, doc });
  const text = await send({ kind: 'text', body: C.entityBody(doc) });
  const read = () => C.readKnown(k, 'p').snippets;
  (p.get(0) as Y.XmlText).insert(3, 's');
  expect(
    read()
      .find((s) => s.snippetId === e.snippetId)!
      .body!.toString(),
  ).not.toContain('maps');
  expect(await C.sourceHash({ kind: 'entity', entry, doc })).not.toBe(e.sourceHash);
  C.setField(i, doc, f, 'second', g);
  const update = await send({ kind: 'field', fieldId: f, value: 'second' });
  expect(update.snippetId).toBe(r.snippetId);
  expect(update.sourceHash).not.toBe(r.sourceHash);
  expect(read().find((s) => s.kind === 'field')!.value).toBe('second');
  await send({ kind: 'entity', entry, doc });
  expect(read()).toHaveLength(3);
  expect(
    read()
      .find((s) => s.kind === 'entity')!
      .body!.toString(),
  ).toContain('maps');
  C.unshare(g, k, 'p', text.snippetId);
  expect(read()).toHaveLength(2);
  C.unshare(g, k, 'p', e.snippetId);
  expect(C.listEntries(k)).toEqual([]);
  // the entity's remaining field snippet and its GM record go with it
  expect(read()).toHaveLength(0);
  expect([...g.getMap('reveals').keys()]).toEqual([]);
  C.publishField(i, doc, g, f);
  expect(C.getFieldValues(doc)[f]).toBe('second');
  expect(C.getFieldValues(g)).toEqual({});
  C.appendRich(C.entityBody(g), C.entityBody(doc));
  C.publishText(C.entityBody(doc), C.entityBody(g), () => C.entityBody(g).delete(0, 1));
  expect(C.entityBody(doc).length).toBe(2);
  expect(C.entityBody(g).length).toBe(0);
});
