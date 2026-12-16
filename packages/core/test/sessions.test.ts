import {it,expect} from 'vitest';
import * as C from '../src/index.js';
import * as Y from 'yjs';

it('installs once, numbers by max and moves only scratch, preserving mentions',()=>{
  const i = new Y.Doc(),g = new Y.Doc(),j = new Y.Doc();
  C.initWorld(i,{name:'I'});
  C.installDefaultTemplates(i);
  expect(C.getType(i,C.SESSION_TYPE)).toBeUndefined();
  const t = C.ensureSessionType(i);
  expect(C.ensureSessionType(i)).toEqual(t);
  expect(t.fields.map(f=>[f.label,f.kind])).toEqual([
    ['Number','number'],['Real date','text'],['In-world date','date'],['Attendees','link']]);
  expect(t.fields[3]!.options.many).toBe(true);
  const a = C.createEntity(i,t.id,'Session 3');
  C.seedSession(i,a.doc,3,'2026-12-16');
  expect(C.nextNumber([a.doc],t)).toBe(4);
  const ctx = C.mirrorContext(i);
  C.entityBody(a.doc).insert(0,C.markdownToBody('Opening',ctx));
  C.entityBody(g).insert(0,C.markdownToBody('Private',ctx));
  const scratch = g.getXmlFragment('scratch');
  C.insertNpc(scratch,'npc');
  expect(C.mentions(scratch)).toEqual(['npc']);
  C.endSession(i,a.doc,g,j);
  expect(C.mentions(C.entityBody(a.doc))).toEqual(['npc']);
  expect(C.entityBody(a.doc).toString()).toContain('Opening');
  expect(C.entityBody(a.doc).toString()).not.toContain('Private');
  expect(C.entityBody(g).toString()).toContain('Private');
  expect(scratch.length).toBe(0);
  expect(C.bodyToMarkdown(C.entityBody(j),ctx)).toBe('## Session 3 · 2026-12-16');
});
