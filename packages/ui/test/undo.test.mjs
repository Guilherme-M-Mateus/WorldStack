// Run: node --test packages/ui/test (Node 24 strips the types from undo.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { History } from '../src/undo.ts';

test('undo walks back across docs in edit order, redo replays, remote updates are not undone', () => {
  const a = new Y.Doc(), b = new Y.Doc(), h = new History();
  h.track(a);
  h.track(b);
  a.getMap('m').set('x', 1);
  b.getMap('m').set('y', 1);
  Y.applyUpdate(a, (() => { const r = new Y.Doc(); r.getMap('m').set('z', 1); return Y.encodeStateAsUpdate(r); })(), 'sync');
  assert.ok(h.undo());
  assert.equal(b.getMap('m').get('y'), undefined);
  assert.equal(a.getMap('m').get('x'), 1);
  assert.ok(h.undo());
  assert.equal(a.getMap('m').get('x'), undefined);
  assert.equal(a.getMap('m').get('z'), 1);
  assert.equal(h.undo(), false);
  assert.ok(h.redo());
  assert.equal(a.getMap('m').get('x'), 1);
  a.getMap('m').set('w', 1); // a new edit drops the redo history
  assert.equal(h.redo(), false);
});
