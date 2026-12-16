# Plan 9 — Table features Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a GM prepare privately, reveal selected material, run sessions and keep a shared journal. Give players their characters and private notes.

**Architecture:** Keep the public index authoritative for replication. Give the editor an explicit view of the indexes and documents available to its audience. Persist named Yjs documents through the existing SQLite queue. Reuse the same view in preview, search, Markdown and assistant reads. Bind each editor to one fragment with an independent write check.

**Tech Stack:** TypeScript, Yjs, React 19, TipTap, SQLite, Hocuspocus, Vitest and Playwright. No new dependencies.

Design: [Plan 9](../specs/2026-12-16-plan-9-table-features-design.md), [§A and §B](../specs/2026-12-14-worldstack-features-design.md#a-roles-secrets--reveals-phase-1). Commands below are acceptance criteria. This is a document-only plan, without a prototype run.

---

## Decisions (deviations from the design are marked)

- Keep `SCHEMA_VERSION = 2` and `DB_VERSION = 5`. Existing public rows stay public. Named documents use existing keys. Upgrade the server first and require updated GM clients before enabling the mirror on these folders. Older clients could import a secret fence as public prose.
- Keep low-level single-index creation for public fixtures and replication. All authoring paths use `createTableEntity` with a secret default. Session is the only automatic public exception. Types and field definitions remain public. Missing or unknown roles grant no access.
- *(Deviation: one SQLite transaction per visibility move, two Yjs transactions.)* A transaction cannot span Y.Docs. Stage both deltas on copies, commit together, then publish. Remote observers may briefly see both entries or neither. Public wins until removed. Never create secretly by inserting into the public index first.
- Store snippets as nested Y.Maps so a fragment can be integrated. Use an entity snippet's `value` for public fields. One entity snapshot and one snapshot per field per recipient, independent text snippets. A field alone never discloses a secret entity's name. Offer the entity snapshot first. Public data takes precedence over old snapshots. Removing an entity grant hides dependent snippets until the entity becomes visible again.
- Hash canonical source content with SHA-256, excluding touch time. Preserve rich marks, mention ids and dates. Text is a one-time copy. No automatic re-send. No access changes to binary assets by hash alone. Preserve the current image authorization boundary and show unavailable media explicitly.
- Use the actual `GET /api/worlds/:id/members` and `PUT /api/worlds/:id/me` routes. Local worlds use owner + Viewer preview, journal and local-only notes. No fabricated player accounts. Preview cannot open private notes, proposals, MCP, settings or write paths.
- Session has a stable type id, an editable ISO local date defaulting to today, and max live session number + 1. End requires confirmation because Recap is public immediately. Offer a separate optional calendar change. Quick NPC uses Ctrl+Shift+N while Run is active.
- Keep secret types, interleaved fences, map secrecy, fog, name generation, AI proposal relocation and battle-map storage out of scope.

## File structure

| File | Responsibility |
|---|---|
| Create `packages/core/src/{audience,reveals,sessions}.ts` | Visibility, snapshots, session operations |
| Modify `packages/core/src/{index,entity,types,templates,links,doc-check,mirror}.ts` | Exports, index targets, template, validation, Markdown |
| Modify `packages/storage/src/{world-store,text,mirror}.ts` | Tracked documents, moves and folder projections |
| Create `packages/storage/src/table-view.ts` and modify `packages/storage/src/index.ts` | Visible reads, links and search |
| Modify `packages/sync-client/src/sync.ts`, `apps/server/src/sync.ts` | Live subscriptions, members and GM validation |
| Modify `packages/ai/src/{world-tools,prompts,changes/engine}.ts` | Reads and draft/accept parity |
| Create `packages/ui/src/{secrets,sessions,notes}.tsx` | Table controls |
| Modify `packages/ui/src/{index,workspace,page,body,settings,assistant,table}.tsx`, `packages/ui/src/style.css` | Integration and permissions |
| Modify `apps/desktop/src/main.tsx`, `apps/desktop/test/editor.spec.ts` | Browser test ports and table walk |
| Create or extend the exact tests listed per task | Regression coverage |
| Modify `apps/desktop/README.md`, `docs/HANDOFF.md` | Usage and limitations at each boundary |

## Branches and PRs

Start from main containing 8d. Run each line only after its predecessor is green.

```bash
git switch -c feat/plan-9a-secrets main              # Tasks 1–7
git switch -c feat/plan-9b-sessions feat/plan-9a-secrets  # Tasks 8–9
git switch -c feat/plan-9c-characters feat/plan-9b-sessions # Tasks 10–11
```

Open one PR per phase targeting its base. Retarget to main after the preceding merge. 9c uses 9b's shared editor even though its domain logic depends only on 9a. Include deviations and actual verification results in each PR.

---

## Phase 9a — Secrets and reveals

### Task 1: Separate type lookup from entry placement and filter by audience

**Files:**
- Modify: `packages/core/src/entity.ts`, `packages/core/src/index.ts`
- Create: `packages/core/src/audience.ts`, `packages/core/test/audience.test.ts`

- [ ] **Step 1: Write the tests**

```ts
import { expect, it } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';

it('places new entries only in gm-index and projects four audiences', () => {
  const index = new Y.Doc(), gm = new Y.Doc(), known = new Y.Doc();
  const t = C.addType(index, { name:'Place', icon:'', color:'', fields:[] });
  const a = C.createEntity(index,t.id,'Port').entry;
  const b = C.createTableEntity(index,gm,t.id,'Vault').entry;
  expect(C.listEntries(index)).toEqual([a]);
  expect(C.listEntries(gm)).toEqual([b]);
  C.putEntry(known,b);
  const pub = [a], hidden = [b];
  const player = {role:'player', userId:'p'} as const;
  const k = {userId:'p', entries:[b], snippets:[{entityId:b.id, kind:'field' as const,
    fieldId:'f', value:0, at:1, snippetId:'s'}]};
  for (const role of ['owner','gm'] as const) {
    expect(C.visibleEntries({role},pub,hidden,k)).toEqual([a,b]);
    expect(C.visiblePage({role},b.id,{}, {f:3},k)).toMatchObject({fields:{f:3},gm:true});
  }
  expect(C.visibleEntries(player,pub,hidden,k)).toEqual([a,b]);
  expect(C.visiblePage(player,b.id,{}, {f:3},k).fields).toEqual({f:0});
  expect(C.visiblePage(player,b.id,{f:false},{f:3},k).fields).toEqual({f:false});
  for (const v of [{role:'viewer'} as const,{...player,userId:'q'}]) {
    expect(C.visibleEntries(v,pub,hidden,k)).toEqual([a]);
    expect(C.visiblePage(v,b.id,{}, {f:3},k)).toEqual({fields:{},gm:false,snippets:[]});
  }
  C.moveEntry(gm,index,b.id);
  expect(C.getEntry(index,b.id)).toEqual(b);
  expect(C.getEntry(gm,b.id)).toBeUndefined();
  C.moveEntry(index,gm,b.id);
  expect(C.getEntry(gm,b.id)).toEqual(b);
});
```

- [ ] **Step 2: Implement and export**

In `entity.ts` extend `createEntity(index: Y.Doc, typeId: string, name: string, target = index)` and `restoreEntry(index: Y.Doc, doc: Y.Doc, target = index)`. Keep `getType(index, ...)`. Use `target` for entriesOf, duplicate checks and the entry transaction. In `audience.ts` use the following. Re-export each new core module from `index.ts` in its task.

```ts
import * as Y from 'yjs';
import { createEntity, getEntry, removeEntity } from './entity.js';
import type { IndexEntry } from './schema.js';

export type Audience = {role:'owner'|'gm'|'viewer'} | {role:'player'; userId:string};
export type Snippet = {snippetId:string; entityId:string; kind:'text'|'field'|'entity';
  at:number; fieldId?:string; value?:unknown; body?:Y.XmlFragment};
export type Known = {userId:string; entries:IndexEntry[]; snippets:Snippet[]};
export const manager = (v:Audience) => v.role === 'owner' || v.role === 'gm';
const own = (v:Audience,k?:Known) => v.role === 'player' && k?.userId === v.userId ? k : undefined;
export function visibleEntries(v:Audience,pub:IndexEntry[],hidden:IndexEntry[],k?:Known) {
  const out = new Map(pub.map(e => [e.id,e]));
  for (const e of manager(v) ? hidden : own(v,k)?.entries ?? [])
    if (!out.has(e.id)) out.set(e.id,e);
  return [...out.values()];
}
export function visiblePage(v:Audience,id:string,pub:Record<string,unknown>,
    secret:Record<string,unknown>,k?:Known) {
  const snippets = (own(v,k)?.snippets ?? []).filter(s => s.entityId === id);
  const fields = manager(v) ? {...secret} : Object.fromEntries(snippets
    .filter(s => s.kind === 'field' && s.fieldId).map(s => [s.fieldId!,s.value]));
  return {fields:{...fields,...pub},gm:manager(v),snippets};
}
export function putEntry(index:Y.Doc,entry:IndexEntry) {
  const {id,...rest} = structuredClone(entry);
  index.getMap<Y.Map<unknown>>('entities').set(id,new Y.Map<unknown>(Object.entries(rest)));
}
export function moveEntry(from:Y.Doc,to:Y.Doc,id:string) {
  const e = getEntry(from,id);
  if (!e || getEntry(to,id)) throw Error('Visibility changed. Reload the page.');
  putEntry(to,e);
  removeEntity(from,id);
}
export function createTableEntity(index:Y.Doc,gm:Y.Doc,type:string,name:string,
    visibility:'secret'|'public'='secret') {
  return createEntity(index,type,name,visibility === 'secret' ? gm : index);
}
```

Call `visiblePage` only after entry membership. Never attach a combined index to a provider. Pass the owning index to `renameEntity`, `syncEntry`, `setExistence` and `endExistence`. For `setField` add optional fifth `target: Y.Doc = doc` for the fields root. Validate against the public doc's metadata and type, transact on target, skip attention and public touch when writing GM values. For private links supply a temporary combined index from Task 4 for validation.

- [ ] **Step 3: Verify** — `pnpm --filter @worldstack/core test && pnpm typecheck`. Expect four audiences, both directions and existing public creation tests green.

### Task 2: Copy rich snapshots, track changes and publish values

**Files:**
- Create: `packages/core/src/reveals.ts`, `packages/core/test/reveals.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write the tests**

```ts
import { expect,it } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';

it('copies, refreshes and removes grants without sharing live nodes', async () => {
  const i = new Y.Doc(), g = new Y.Doc(), k = new Y.Doc();
  const t = C.addType(i,{name:'Hero',icon:'',color:'',fields:[{label:'Lie',kind:'text',gmOnly:true}]});
  const {entry,doc} = C.createEntity(i,t.id,'Mara');
  const f = t.fields[0]!.id;
  C.setField(i,doc,f,'first',g);
  expect(C.getFieldValues(doc)).toEqual({});
  const p = new Y.XmlElement('paragraph');
  p.insert(0,[new Y.XmlText('map')]);
  C.entityBody(doc).insert(0,[p]);
  const send = (s:C.Source) => C.share(g,k,'p',entry.id,s);
  const r = await send({kind:'field',fieldId:f,value:'first'});
  const e = await send({kind:'entity',entry,doc});
  const text = await send({kind:'text',body:C.entityBody(doc)});
  const read = () => C.readKnown(k,'p').snippets;
  (p.get(0) as Y.XmlText).insert(3,'s');
  expect(read().find(s=>s.snippetId===e.snippetId)!.body!.toString()).not.toContain('maps');
  expect(await C.sourceHash({kind:'entity',entry,doc})).not.toBe(e.sourceHash);
  C.setField(i,doc,f,'second',g);
  const update = await send({kind:'field',fieldId:f,value:'second'});
  expect(update.snippetId).toBe(r.snippetId);
  expect(update.sourceHash).not.toBe(r.sourceHash);
  expect(read().find(s=>s.kind==='field')!.value).toBe('second');
  await send({kind:'entity',entry,doc});
  expect(read()).toHaveLength(3);
  expect(read().find(s=>s.kind==='entity')!.body!.toString()).toContain('maps');
  C.unshare(g,k,'p',e.snippetId);
  expect(C.listEntries(k)).toEqual([]);
  C.unshare(g,k,'p',text.snippetId);
  expect(read()).toHaveLength(1);
  C.publishField(i,doc,g,f);
  expect(C.getFieldValues(doc)[f]).toBe('second');
  expect(C.getFieldValues(g)).toEqual({});
  C.appendRich(C.entityBody(g),C.entityBody(doc));
  C.publishText(C.entityBody(doc),C.entityBody(g),()=>C.entityBody(g).delete(0,1));
  expect(C.entityBody(doc).length).toBe(2);
  expect(C.entityBody(g).length).toBe(0);
});
```

- [ ] **Step 2: Implement snapshots**

```ts
import * as Y from 'yjs';
import { entityBody,getFieldValues,listEntries,removeEntity,setField } from './entity.js';
import { putEntry,type Known,type Snippet } from './audience.js';
import { newId,type IndexEntry } from './schema.js';

export type Source = {kind:'field';fieldId:string;value:unknown} |
  {kind:'entity';entry:IndexEntry;doc:Y.Doc} | {kind:'text';body:Y.XmlFragment};
export type Reveal = Pick<Snippet,'snippetId'|'kind'|'fieldId'|'at'> & {userId:string;sourceHash:string};
const records = (g:Y.Doc) => g.getMap<Reveal>('reveals');
const rows = (k:Y.Doc) => k.getMap<Y.Map<unknown>>('snippets');
export function readKnown(k:Y.Doc,userId:string):Known {
  return {userId,entries:listEntries(k),snippets:[...rows(k)].map(([snippetId,m]) =>
    ({...Object.fromEntries(m),snippetId}) as Snippet)};
}
export function appendRich(to:Y.XmlFragment,from:Y.XmlFragment) {
  const nodes = from.toArray().map(n => {
    if (n instanceof Y.XmlElement || n instanceof Y.XmlText) return n.clone();
    throw Error('Unsupported rich text');
  });
  to.insert(to.length,nodes);
}
export function publishText(to:Y.XmlFragment,selection:Y.XmlFragment,cut:()=>void) {
  if (!selection.length) throw Error('Select text first');
  appendRich(to,selection);
  cut();
}
export function publishField(index:Y.Doc,doc:Y.Doc,g:Y.Doc,id:string) {
  const fields = g.getMap('fields');
  if (!fields.has(id) || doc.getMap('fields').has(id)) throw Error('Check field visibility');
  setField(index,doc,id,fields.get(id));
  fields.delete(id);
}
function xml(f:Y.XmlFragment):unknown[] {
  return f.toArray().map(n => {
    if (n instanceof Y.XmlText) return n.toDelta();
    if (n instanceof Y.XmlElement) return [n.nodeName,n.getAttributes(),xml(n)];
    throw Error('Unsupported node');
  });
}
function capture(s:Source) {
  const d = new Y.Doc();
  const body = entityBody(d);
  if (s.kind !== 'field') appendRich(body,s.kind === 'text' ? s.body : entityBody(s.doc));
  const entry = s.kind === 'entity' ? structuredClone(s.entry) : undefined;
  const value = s.kind === 'entity' ? getFieldValues(s.doc) :
    s.kind === 'field' ? structuredClone(s.value) : undefined;
  const fieldId = s.kind === 'field' ? s.fieldId : undefined;
  const data = JSON.stringify([s.kind,fieldId,value,entry && {...entry,updated:0},xml(body)],
    (_,v) => v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])) : v);
  return {entry,value,fieldId,body,data};
}
async function digest(data:string) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export const sourceHash = (s:Source) => digest(capture(s).data);
export async function share(g:Y.Doc,k:Y.Doc,userId:string,entityId:string,s:Source):Promise<Reveal> {
  const {entry,value,fieldId,body,data} = capture(s);
  if (entry && entry.id !== entityId) throw Error('Wrong entity');
  if (s.kind === 'field' && value === undefined) throw Error('Field is empty');
  const sourceHash = await digest(data);
  // Text selections have no stable source range. Never offer Update for them.
  const prior = s.kind === 'text' ? undefined : [...records(g).values()].find(r =>
    r.userId === userId && r.kind === s.kind && r.fieldId === fieldId);
  const snippetId = prior?.snippetId ?? newId(), at = Date.now();
  const r:Reveal = {snippetId,userId,kind:s.kind,sourceHash,at,...(fieldId ? {fieldId} : {})};
  k.transact(()=>{
    if (entry) putEntry(k,entry);
    const m = new Y.Map<unknown>();
    rows(k).set(snippetId,m);
    m.set('entityId',entityId);
    m.set('kind',s.kind);
    m.set('at',at);
    if (fieldId) m.set('fieldId',fieldId);
    if (value !== undefined) m.set('value',value);
    if (s.kind !== 'field') m.set('body',body.clone());
  });
  records(g).set(snippetId,r);
  return r;
}
export function unshare(g:Y.Doc,k:Y.Doc,userId:string,id:string) {
  const r = records(g).get(id), m = rows(k).get(id);
  if (!r || r.userId !== userId || !m) throw Error('Reload reveals');
  const entity = m.get('entityId') as string;
  k.transact(()=>{
    rows(k).delete(id);
    if (r.kind === 'entity' && ![...rows(k).values()].some(x =>
        x.get('kind') === 'entity' && x.get('entityId') === entity)) removeEntity(k,entity);
  });
  records(g).delete(id);
}
```

Load `k` by the selected player's id. Resolve the matching GM doc from the page id. Before Update, rebuild the source from current values, check the record still exists and compare hashes. A deleted source offers only Remove. Compare after document changes, discarding stale async results. Use one fresh capture per recipient. For a move to everyone, require a public entry first. Never send Yjs update bytes from a GM doc to a player.

- [ ] **Step 3: Verify** — `pnpm --filter @worldstack/core test && pnpm typecheck`. Expect independent text, field and entity snapshots and no GM residue after publish.

### Task 3: Track named documents and commit visibility changes

**Files:**
- Modify: `packages/storage/src/world-store.ts`, `packages/storage/test/world-store.test.ts`

- [ ] **Step 1: Append these tests using newWorld and quiet**

```ts
it('reloads named docs, applies incoming changes live and preserves visibility',async()=>{
  const {world:w,dir,person} = await newWorld();
  const id = entityMeta(await w.createTableEntity(person.id,'Moth')).id;
  expect(getEntry(w.index,id)).toBeUndefined();
  const names = ['entity/'+id+'/gm','known/p','journal','notes/p'];
  for (const name of names) {
    const [a,b] = await Promise.all([w.named(name),w.named(name)]);
    expect(a).toBe(b);
    write(a,name);
    const remote = new Y.Doc();
    remote.getMap('test').set('n',1);
    await w.receiveReplica(name,Y.encodeStateAsUpdate(remote));
    expect(a.getMap('test').get('n')).toBe(1);
  }
  await w.setPublic(id,true);
  expect(getEntry(w.index,id)?.name).toBe('Moth');
  await w.setPublic(id,false);
  await w.close();
  const r = await WorldStore.open(dir,nodePlatform,quiet);
  expect(getEntry(await r.named('gm-index'),id)?.name).toBe('Moth');
  expect(getEntry(r.index,id)).toBeUndefined();
  for (const name of names) expect(entityBody(await r.named(name)).toString()).toContain(name);
  await r.trashEntity(id);
  await r.restoreEntity(id);
  expect(getEntry(r.index,id)).toBeUndefined();
  expect(getEntry(await r.named('gm-index'),id)).toBeDefined();
  await r.close();
});

it('does not publish either half of a failed move', async()=>{
  const {platform,failing} = failingPlatform();
  const w = await WorldStore.create(await tempDir(),{name:'I'},platform);
  const t = addType(w.index,{name:'Hero',icon:'',color:'',fields:[]});
  const id = entityMeta(await w.createTableEntity(t.id,'Hidden')).id;
  await w.flush();
  failing.exec.push('COMMIT');
  await expect(w.setPublic(id,true)).rejects.toThrow('injected');
  failing.exec.length = 0;
  expect(getEntry(w.index,id)).toBeUndefined();
  expect(getEntry(await w.named('gm-index'),id)?.name).toBe('Hidden');
  await w.close();
});
```

- [ ] **Step 2: Implement the WorldStore methods**

Import `moveEntry` from core. Preserve the existing `createEntity` saveFull, track and schedule sequence by adding a third `target = this.index` argument passed through to core. Use a separate full-key map to avoid confusing `entity/id/gm` with an entity id.

```ts
#named = new Map<string,{doc:Y.Doc;detach:()=>void}>();
#opening = new Map<string,Promise<Y.Doc>>();
named(name:string):Promise<Y.Doc> {
  this.#assertOpen();
  if (!/^(gm-index|journal|(?:known|notes)\/[^/]+|entity\/[^/]+\/gm)$/.test(name))
    throw new StorageError('Invalid table document');
  const current = this.#named.get(name);
  if (current) return Promise.resolve(current.doc);
  const pending = this.#opening.get(name);
  if (pending) return pending;
  const load = this.queue.run(async()=>{
    const doc = new Y.Doc();
    await this.store.load(name,doc);
    this.#assertOpen();
    const detach = this.access === 'readwrite' ? this.store.attach(name,doc) : ()=>{};
    this.#named.set(name,{doc,detach});
    this.#notify(name);
    return doc;
  }).finally(()=>this.#opening.delete(name));
  this.#opening.set(name,load);
  return load;
}
async createTableEntity(type:string,name:string,visibility:'secret'|'public'='secret') {
  return this.createEntity(type,name,visibility === 'public' ? this.index : await this.named('gm-index'));
}
async setPublic(id:string,publish:boolean) {
  const gm = await this.named('gm-index');
  await this.#commitDocs([['index',this.index],['gm-index',gm]],copies=>
    moveEntry(copies[publish?1:0]!,copies[publish?0:1]!,id));
}
async #commitDocs(pairs:readonly (readonly [string,Y.Doc])[],edit:(copies:Y.Doc[])=>void) {
  await this.flush();
  await this.queue.run(async()=>{
    this.#assertWritable();
    const copies = pairs.map(([,live])=>{
      const copy = new Y.Doc();
      Y.applyUpdate(copy,Y.encodeStateAsUpdate(live));
      return copy;
    });
    const deltas = new Map<number,Uint8Array>();
    copies.forEach((d,i)=>d.on('update',(u:Uint8Array)=>{
      const old = deltas.get(i);
      deltas.set(i,old ? Y.mergeUpdates([old,u]) : u);
    }));
    try {
    edit(copies);
    await this.#transaction(async()=>{
      for (const [i,u] of deltas)
        await this.db.run('INSERT INTO updates (doc,data) VALUES (?,?)',[pairs[i]![0],u]);
    });
    for (const [i,u] of deltas) Y.applyUpdate(pairs[i]![1],u,FROM_STORAGE);
    for (const [i,u] of deltas) this.#notify(pairs[i]![0],u);
    } finally { for (const d of copies) d.destroy(); }
  });
}
```

Use `FROM_STORAGE` from `docstore.ts` to avoid duplicate writes. Hold the UI busy and serialize inbound changes to those documents during commit. Reject a move if the expected source or target changed before staging. Use this primitive for session end in Task 8. No nested `queue.run`.

In `receiveReplica` await `#opening.get(name)` before testing `#named`. Apply to a tracked doc with origin `this.store` (DocStore.attach persists it), otherwise retain the existing append path. Include `#named.has(name)` in `isOpenDocument`. Detach and destroy all tracked documents on close. In `#track` resolve the current entry owner for each update. Before trash, restore, purge and type-wide edits load gm-index outside the queue. Store secret trash provenance in the existing `meta` table under `'secret-trash/'+id` in the trash transaction. Read and remove that flag in the restore transaction, pass the matching target to `restoreEntry` and rollback removal, clear on purge. Purge both entity keys using `DocStore.purge`. Never let a cached GM entry grant a player write access. Keep the public indexer public. No change to DocStore's persistence format.

- [ ] **Step 3: Verify** — `pnpm --filter @worldstack/storage test && pnpm typecheck`. Expect one live instance per key, persistence across close and a private restore.

### Task 4: Resolve visible documents, search and backlinks

**Files:**
- Create: `packages/storage/src/table-view.ts`, `packages/storage/test/table-view.test.ts`
- Modify: `packages/storage/src/index.ts`, `packages/storage/src/text.ts`

- [ ] **Step 1: Test with both copies present**

```ts
import {expect,it} from 'vitest';
import * as C from '@worldstack/core';
import {WorldStore,tableView} from '../src/index.js';
import {nodePlatform} from '../src/node.js';
import {tempDir} from './helpers.js';

it('reads the snapshot despite a newer live private document',async()=>{
  const w = await WorldStore.create(await tempDir(),{name:'I'},nodePlatform);
  try {
    const t = C.addType(w.index,{name:'City',icon:'',color:'',fields:[]});
    const d = await w.createTableEntity(t.id,'East');
    const id = C.entityMeta(d).id, gm = await w.named('gm-index');
    const g = await w.named('entity/'+id+'/gm');
    const target = C.entityMeta(await w.createEntity(t.id,'West')).id;
    const ctx = C.mirrorContext(w.index);
    C.entityBody(g).insert(0,C.markdownToBody('Password [[West]]',ctx));
    await C.share(g,await w.named('known/p'),'p',id,{kind:'entity',entry:C.getEntry(gm,id)!,doc:d});
    C.renameEntity(gm,d,'North');
    const p = await tableView(w,{role:'player',userId:'p'});
    expect(C.entityMeta(await p.doc(id)).name).toBe('East');
    expect(await p.search('Password')).toEqual([]);
    expect(await p.backlinks(target)).toEqual([]);
    const v = await tableView(w,{role:'viewer'});
    await expect(v.doc(id)).rejects.toThrow();
    const a = await tableView(w,{role:'gm'});
    expect((await a.search('Password'))[0]?.id).toBe(id);
    expect(await a.backlinks(target)).toContain(id);
  } finally { await w.close(); }
});
```

- [ ] **Step 2: Export tableView from the storage barrel**

Use an ephemeral lookup copy. For an entity visible only by grant, materialize metadata and fields on a detached doc. Keep snippets separate from editable public content. Restrict results before ranking or displaying snippets.

```ts
import * as C from '@worldstack/core';
import * as Y from 'yjs';
import type {WorldStore} from './world-store.js';
import {searchableText} from './text.js';

export async function tableView(w:WorldStore,v:C.Audience) {
  const gm = C.manager(v) ? await w.named('gm-index') : undefined;
  const k = v.role === 'player' ? C.readKnown(await w.named('known/'+v.userId),v.userId) : undefined;
  const entries = C.visibleEntries(v,C.listEntries(w.index),gm ? C.listEntries(gm) : [],k);
  const index = new Y.Doc();
  Y.applyUpdate(index,Y.encodeStateAsUpdate(w.index));
  for (const e of entries) if (!C.getEntry(index,e.id)) C.putEntry(index,e);
  async function doc(id:string) {
    const e = entries.find(x=>x.id===id);
    if (!e) throw Error('Unavailable entity');
    if (C.getEntry(w.index,id) || (gm && C.getEntry(gm,id))) return w.entity(id);
    const s = k?.snippets.find(x=>x.entityId===id && x.kind==='entity');
    if (!s?.body) throw Error('Incomplete snapshot');
    const d = new Y.Doc();
    for (const [key,x] of Object.entries(e)) d.getMap('meta').set(key,x);
    for (const [key,x] of Object.entries(s.value as Record<string,unknown>)) d.getMap('fields').set(key,x);
    C.appendRich(C.entityBody(d),s.body);
    return d;
  }
  async function projected(id:string) {
    const d = await doc(id), copy = new Y.Doc();
    Y.applyUpdate(copy,Y.encodeStateAsUpdate(d));
    const g = gm ? await w.named('entity/'+id+'/gm') : undefined;
    const page = C.visiblePage(v,id,C.getFieldValues(d),g ? C.getFieldValues(g) : {},k);
    for (const [key,x] of Object.entries(page.fields)) copy.getMap('fields').set(key,x);
    if (g) C.appendRich(C.entityBody(copy),C.entityBody(g));
    for (const s of page.snippets) if (s.kind==='text' && s.body) C.appendRich(C.entityBody(copy),s.body);
    return copy;
  }
  async function backlinks(id:string) {
    const ids:string[] = [];
    for (const e of entries) if (C.extractLinks(index,await projected(e.id)).includes(id)) ids.push(e.id);
    return ids;
  }
  async function search(q:string,limit=20) {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hits:{id:string;name:string;snippet:string}[] = [];
    if (!terms.length) return hits;
    for (const {id,name} of entries) {
      const body = searchableText(index,await projected(id));
      const text = (name+' '+body).toLowerCase();
      if (terms.every(t=>text.includes(t))) hits.push({id,name,snippet:body.slice(0,160)});
      if (hits.length>=limit) break;
    }
    return hits;
  }
  return {index,entries,gm,k,doc,projected,backlinks,search};
}
export type TableView = Awaited<ReturnType<typeof tableView>>;
```

Use existing `searchableText` from `storage/src/text.ts` and `extractLinks` from `core/src/links.ts`. Apply the workspace's date restriction to the entries passed to search and backlinks before iterating. Where a viewing day differs from campaign time, pass it through an optional `day` argument to `searchableText` in `packages/storage/src/text.ts` (modify), defaulting to campaign day. Omit dated content without a resolvable day for restricted audiences. Retain SQL search for ordinary public GM queries without overlays. Scope view lifetime to world, audience and revision. Discard in-flight results when any changes. Avoid retaining every visited document during scans by using `withEntity(id, clone)` for live read copies, with a synchronous clone callback. Load named documents before entering queued callbacks.

- [ ] **Step 3: Verify** — `pnpm --filter @worldstack/storage test && pnpm typecheck`. Expect East only for p, no viewer access and GM-only backlinks.

### Task 5: Accept GM roots and connect members and live channels

**Files:**
- Modify: `packages/core/src/doc-check.ts`, `packages/core/test/doc-check.test.ts`, `apps/server/src/sync.ts`, `apps/server/test/sync.test.ts`, `packages/sync-client/src/sync.ts`, `packages/sync-client/test/sync.test.ts`

- [ ] **Step 1: Append these Vitest cases in file order (core, server, sync-client)**

```ts
it('accepts GM scratch and records only on the GM doc',async()=>{
  const C = await import('../src/index.js');
  const Y = await import('yjs');
  const g = new Y.Doc();
  g.getXmlFragment('scratch').insert(0,[new Y.XmlElement('paragraph')]);
  g.getMap('reveals').set('s',{snippetId:'s',kind:'text',userId:'p',sourceHash:'abc',at:1});
  expect(C.checkGmDoc(g)).toEqual([]);
  expect(C.checkEntityDoc(g,'x')).not.toEqual([]);
  g.getMap('fields').set('bad',new Y.Map());
  expect(C.checkGmDoc(g)).not.toEqual([]);
});
```

```ts
it('persists GM roots and isolates a second player',async()=>{
  const t = await table();
  const invite = (await t.s.api('POST','/api/worlds/'+W+'/invites',{role:'player'},t.owner.token)).json.token;
  const other = (await t.s.api('POST','/api/auth/register',{username:'second',password:PASSWORD,invite})).json.user.id;
  const key = W+'/entity/'+t.aria+'/gm';
  const g = t.s.connect(key,t.gm.token);
  await g.ready();
  g.doc.getXmlFragment('scratch').insert(0,[new Y.XmlElement('paragraph')]);
  await until(async()=>await t.s.serverDoc(key,d=>d.getXmlFragment('scratch').length)===1);
  for (const path of [key,W+'/gm-index',W+'/known/'+other,W+'/notes/'+other])
    expect(await t.s.connect(path,t.player.token).denied()).toBeTruthy();
});
```

```ts
it('lists members, uploads private roots and follows the live GM index',async()=>{
  const t = await setup();
  const p = await t.invite('player');
  const gm = await t.join(await t.invite('gm'),'second-gm');
  expect((await t.sync.members()).find(m=>m.userId===p.userId)).toMatchObject({role:'player',notesShared:false});
  const id = entityMeta(await t.store.createTableEntity(t.type.id,'Spy')).id;
  const key = 'entity/'+id+'/gm';
  (await t.store.named(key)).getMap('fields').set('motive','gold');
  await t.store.flush();
  await until(async()=>{
    await t.sync.syncNow();
    await gm.syncNow();
    return (await gm.store.named(key)).getMap('fields').get('motive')==='gold';
  },10000);
  expect((await gm.store.named('gm-index')).getMap('entities').has(id)).toBe(true);
  const player = await t.join(p,'player-cache');
  expect(player.canWrite('entity/'+id)).toBe(false);
  expect((await player.store.replicaNames()).map(r=>r.doc)).not.toContain(key);
});
```

- [ ] **Step 2: Implement without widening public validation**

Extract the existing `fields` loop of `checkEntityDoc` into `checkValues(doc:Y.Doc):string[]` and call from both. In `beforeSync` select `checkGmDoc` for `entity-gm` before the public entity branch. Keep `checkIndexDoc` for gm-index, document size limits, pending-update checks and all role gates. Keep the existing server tests for secret public-doc denial, Aria vs Corin, reassignment and revocation. No permission changes to `apps/server/src/docs.ts`.

```ts
export function checkGmDoc(doc:Y.Doc):string[] {
  const errors = checkRoots(doc,{fields:'map',body:'xml',scratch:'xml',reveals:'map'});
  if (errors.length) return errors;
  for (const [id,r] of doc.getMap('reveals')) {
    if (!isObj(r) || r instanceof Y.AbstractType || r.snippetId!==id || !isText(r.userId) ||
        !isText(r.sourceHash) || !Number.isSafeInteger(r.at) ||
        !['field','entity','text'].includes(String(r.kind)) || (r.kind==='field' && !isText(r.fieldId)))
      errors.push('Invalid reveal '+id);
  }
  return checkValues(doc);
}
```

Add `export interface Member {userId:string; username:string; role:Role; notesShared:boolean}` in sync.ts and the following WorldSync members. Reuse `Session.request` for authenticated requests. Keep `canWrite` authoritative.

```ts
get userId() { return this.session.userId!; }
async members():Promise<Member[]> {
  const r = await this.session.request('/api/worlds/'+this.id+'/members');
  if (!r.ok) throw Error('Cannot load members');
  return await r.json() as Member[];
}
```

In `#scan` replace `gm.close()` and deletion with `names.add('gm-index')` and skip that key at the top of the names loop before UUID parsing. Schedule a rescan for gm-index in the constructor just as for index. Refresh `extra` on regular scans to discover new grants. Close channels on permission loss. Use `onReplicaChange` to invalidate views after persisted named updates. Preserve the separate committed replica.

- [ ] **Step 3: Verify** — `pnpm --filter @worldstack/core test && pnpm --filter @worldstack/server test && pnpm --filter @worldstack/sync-client test && pnpm typecheck`. Expect accepted GM scratch, live secret replication and all role cases green.

### Task 6: Round-trip secret Markdown and export player snapshots

**Files:**
- Modify: `packages/core/src/mirror.ts`, `packages/core/test/mirror.test.ts`, `packages/storage/src/mirror.ts`, `packages/storage/test/mirror.test.ts`, `packages/ui/src/index.tsx`

- [ ] **Step 1: Append core tests using world()**

```ts
it('round trips a private body and fields separately and discards known input',()=>{
  const {index,aria,field} = world(), ctx = mirrorContext(index);
  const g = new Y.Doc(), dest = new Y.Doc();
  setField(index,aria.doc,field('Motive'),'Crown',g);
  entityBody(g).insert(0,markdownToBody('**Hidden** [[Port Sel]]',ctx));
  entityBody(aria.doc).insert(0,markdownToBody('Public',ctx));
  const md = entityToMarkdown(ctx,aria.doc,false,{gm:g});
  expect(md).toContain('gm:\n  Motive: Crown');
  expect(md).toContain(':::secret\n');
  const file = parseEntityFile(md);
  expect(file.body).toBe('Public');
  expect(file.secret).toContain('[[Port Sel]]');
  expect(applyEntityFile(ctx,aria.doc,undefined,file,{gm:dest})).toEqual([]);
  expect(dest.getMap('fields').get(field('Motive'))).toBe('Crown');
  expect(entityBody(dest).toString()).toBe(entityBody(g).toString());
  expect(aria.doc.getMap('fields').has(field('Motive'))).toBe(false);
  const player = entityToMarkdown(ctx,aria.doc,false,{known:'A clue'});
  expect(player).not.toContain('Crown');
  expect(player).toContain(':::known\nA clue\n:::');
  expect(parseEntityFile(player).body).toBe('Public');
  expect(()=>parseEntityFile('Public\n:::secret\nleak')).toThrow(MirrorParseError);
  expect(parseEntityFile('A\n:::secret\n:::when from="300"\nx\n:::\n:::').secret).toContain('x\n:::');
});
```

- [ ] **Step 2: Separate body channels before merging**

Extend `EntityFile` with `secret?:string`. Add final `parts: {gm?:Y.Doc;known?:string} = {}` to `entityToMarkdown` and `applyEntityFile`. Call `splitTable` on the body in both parseEntityFile returns. Reserve standalone table delimiters outside code fences. Reject malformed, duplicated or interleaved sections before applying any field. Support nested dated blocks.

```ts
function splitTable(src:string):Pick<EntityFile,'body'|'secret'> {
  const lines = src.trim().split('\n');
  let start = -1, depth = 0, code = '';
  for (const [i,line] of lines.entries()) {
    if (code) {
      if (line.trim().startsWith(code) && !line.trim().slice(code.length).trim()) code = '';
      continue;
    }
    const marker = /^ {0,3}(\x60{3,}|\x7e{3,})/.exec(line);
    if (marker) { code = marker[1]!; continue; }
    if (/^:::(secret|known)\s*$/.test(line)) {
      if (start>=0) throw new MirrorParseError('Only one trailing table section is allowed');
      start=i;
    } else if (start>=0 && /^:::when\b/.test(line)) depth++;
    else if (start>=0 && /^:::\s*$/.test(line)) {
      if (depth>0) { depth--; continue; }
      if (i!==lines.length-1) throw new MirrorParseError('Table section must come last');
      const body = lines.slice(0,start).join('\n').trim();
      return lines[start]!.trim()===':::known' ? {body} :
        {body,secret:lines.slice(start+1,i).join('\n').trim()};
    }
  }
  if (start>=0) throw new MirrorParseError('Unclosed table section');
  return {body:src.trim()};
}
function tableBody(body:string,ctx:MirrorContext,parts:{gm?:Y.Doc;known?:string}) {
  if (splitTable(body).body!==body.trim()) throw new MirrorParseError('Reserved table delimiter');
  const text = parts.gm ? bodyToMarkdown(entityBody(parts.gm),ctx) : parts.known;
  if (!text) return body;
  const result = [body,':::'+(parts.gm?'secret':'known')+'\n'+text+'\n:::'].filter(Boolean).join('\n\n');
  splitTable(result);
  return result;
}
```

Use `tableBody(bodyToMarkdown(entityBody(doc),ctx),ctx,parts)` in the writer. Replace the old secret field loop with the following. Preserve public field keys, including duplicates. Reserve `revealed` in RESERVED for a separate id-keyed public map for published GM field values. Keep `gm:` exclusively for unpublished values. In the old Motive fixture return `gm:new Y.Doc()` from world(), pass `w.gm` as the fifth argument of the Motive setter and `{gm:w.gm}` to both exports of the filled fixture. Import into a separate `const gm = new Y.Doc()` via `{gm}`, assert its Motive and pass that same option to the fresh export. In storage's file discovery test resolve Ember Hold in `await world.named('gm-index')` and assert it is absent from the public index.

```ts
const privateValues = parts.gm ? getFieldValues(parts.gm) : {};
const hidden = Object.fromEntries([...gm].filter(([,f])=>f.id in privateValues)
  .map(([key,f])=>[key,formatValue(ctx,f,privateValues[f.id])]));
const revealed = Object.fromEntries([...gm.values()].filter(f=>f.id in values)
  .map(f=>[f.id,formatValue(ctx,f,values[f.id])]));
if (Object.keys(hidden).length) front.gm = hidden;
if (Object.keys(revealed).length) front.revealed = revealed;
```

For import append a third tuple to `sets` with `new Map([...gm.values()].map(f=>[f.id,f]))`, old/new `revealed` objects and prefix `'revealed.'`. Reject creating public values via this tuple unless the field already exists publicly. In the parsed-value try block and immediately after public merge respectively use:

```ts
if (prefix==='gm.' && !parts.gm) throw new ValidationError('GM access required');
if (prefix==='revealed.' && !doc.getMap('fields').has(f.id)) throw new ValidationError('Reveal in the app');
setField(ctx.index,doc,f.id,parsed.value,prefix==='gm.' ? parts.gm : doc);
```

```ts
if ((was.secret ?? '') !== (theirs.secret ?? '')) {
  if (!parts.gm) problems.push('GM access required');
  else mergeBody(ctx,parts.gm,was.secret ?? '',theirs.secret ?? '');
}
```

Export this serializer from core mirror.ts for both the folder and assistant. Import IndexEntry and Snippet as types. Never merge known content.

```ts
export function knownMarkdown(ctx:MirrorContext,e:IndexEntry,snippets:Snippet[]):string {
  const fields = getType(ctx.index,e.typeId)?.fields ?? [];
  return snippets.filter(s=>s.entityId===e.id && s.kind!=='entity').map(s=>{
    if (s.kind==='text' && s.body) return bodyToMarkdown(s.body,ctx);
    const f = fields.find(x=>x.id===s.fieldId);
    return f ? f.label+' — '+JSON.stringify(formatValue(ctx,f,s.value)) : '';
  }).filter(Boolean).join('\n\n');
}
```

 For known-only entities export metadata with the whole public snapshot inside the write-only fence. Use the same public field formatting as for ordinary pages. Build the snapshot text with `entityToMarkdown(ctx,snapshot,true)`, append the formatted snippets, and pass that text as `known` when serializing an empty detached entity containing only the snapshot meta. Skip the stale entity snippet when a live public entry exists. Mark their rows non-importable. For public entities include text snippets via `bodyToMarkdown` and field snippets via `formatValue` with labels. Use `tableView` in Mirror's write, scan, rename and discovery passes. Resolve `parts.gm` before queued reads. Use `createTableEntity` for new files. On gm-index or known changes invalidate layout, on entity GM updates dirty that id. Supply `MirrorOptions.audience?:()=>Audience|undefined` in App using the actual session, default owner for unbound callers. Pause scans before role resolution and during preview. On audience change discard stale work, regenerate from authorized docs before importing any files. Never import an old GM export as player content.

- [ ] **Step 3: Add storage integration coverage**

Append to `packages/storage/test/mirror.test.ts` using local imports so it is independent of fixture names.

```ts
it('tracks private files without publishing the entry',async()=>{
  const C = await import('@worldstack/core');
  const {WorldStore} = await import('../src/index.js');
  const {nodePlatform} = await import('../src/node.js');
  const {tempDir} = await import('./helpers.js');
  const dir = await tempDir();
  const w = await WorldStore.create(dir,{name:'I'},nodePlatform);
  const t = C.addType(w.index,{name:'Hero',icon:'',color:'',fields:[]});
  const id = C.entityMeta(await w.createTableEntity(t.id,'East')).id;
  const g = await w.named('entity/'+id+'/gm');
  C.entityBody(g).insert(0,C.markdownToBody('Cipher',C.mirrorContext(w.index)));
  const m = w.mirror({canWrite:()=>true});
  try {
    await m.start();
    await m.stop();
    const text = new TextDecoder().decode(await nodePlatform.fs.readFile(dir+'/Hero/East.md'));
    expect(text).toContain(':::secret\nCipher');
    expect(C.getEntry(w.index,id)).toBeUndefined();
  } finally { await w.close(); }
});
```

Run `pnpm --filter @worldstack/core test && pnpm --filter @worldstack/storage test && pnpm typecheck`. Expect private round trips, discarded known edits and all previous merge cases green.

### Task 7: Connect GM editors, reveals, View as and assistant tools

**Files:**
- Modify: `packages/ai/src/world-tools.ts`, `packages/ai/src/changes/engine.ts`, `packages/ai/src/prompts.ts`, `packages/ai/test/changes.test.ts`, `packages/ai/test/world-tools.test.ts`
- Create: `packages/ui/src/secrets.tsx`
- Modify: `packages/ui/src/{workspace,page,body,settings,assistant,table}.tsx`, `packages/ui/src/style.css`, `apps/desktop/test/editor.spec.ts`, `apps/desktop/README.md`, `docs/HANDOFF.md`

- [ ] **Step 1: Append to changes.test.ts**

```ts
it('drafts a private NPC, edits GM prose and gates reads',async()=>{
  const {w,person} = await world();
  try {
    const {worldTools} = await import('../src/world-tools.js');
    const f = C.addField(w.index,person.id,{label:'Lie',kind:'text',gmOnly:true});
    const op:Op = {kind:'entity',id:'a',ref:'e1',typeId:person.id,
      proposed:'---\nname: Luna\ngm:\n  Lie: Crown\n---\nPublic\n\n:::secret\nMoon\n:::'};
    expect((await previewOp(w,{...meta,ops:[]},op)).problems).toEqual([]);
    const gm = await w.named('gm-index');
    expect(C.listEntries(gm)).toHaveLength(0);
    const refs = new Map<string,string>();
    expect(await applyOp(w,op,refs)).toEqual([]);
    const id = refs.get('e1')!;
    expect(C.getEntry(w.index,id)).toBeUndefined();
    expect(C.getEntry(gm,id)?.name).toBe('Luna');
    const g = await w.named('entity/'+id+'/gm');
    expect(C.getFieldValues(g)[f.id]).toBe('Crown');
    const tools = worldTools({world:w,visible:()=>true,audience:{role:'gm'}});
    const read = ()=>tools.find(t=>t.name==='read_entity')!.run({id});
    const base = String(await read());
    expect(base).toContain(':::secret\nMoon');
    const edit:Op = {kind:'edit',id:'b',entityId:id,base,proposed:base.replace('Moon','Sun')};
    expect((await previewOp(w,{...meta,ops:[]},edit)).problems).toEqual([]);
    expect(C.entityBody(g).toString()).toContain('Moon');
    expect(await applyOp(w,edit,refs)).toEqual([]);
    expect(await read()).toContain('Sun');
    expect(C.entityBody(await w.entity(id)).toString()).not.toContain('Sun');
    const viewer = worldTools({world:w,visible:()=>true,audience:{role:'viewer'}});
    await expect(viewer.find(t=>t.name==='read_entity')!.run({id})).rejects.toThrow();
  } finally { await w.close(); }
});
```

- [ ] **Step 2: Adapt AI reads and writes**

Add `audience?:C.Audience` to `WorldAccess`, default viewer without an explicit manager context. Pass actual role from `assistant.tsx` for chat and MCP, including the player id. Require both manager and `a.propose` for mutation tools. Update existing proposal fixtures in world-tools.test.ts to pass owner. In changes.test.ts change post-accept Mira, Lady Mira and New lookups and permission callbacks to use the manager union. Keep public fixture assertions. Include `gmOnly:true` on private type descriptors only for managers.

In `worldTools` obtain a fresh `tableView` at tool invocation, intersect with `a.visible` and use that index for all ids, maps, list, search, timeline and backlink results. Use the same rule for nested targets. For `read_entity`:

```ts
async function markdown(id:string) {
const view = await tableView(world,a.audience ?? {role:'viewer'});
const entry = view.entries.find(e=>e.id===id && a.visible(e));
if (!entry) throw Error('There is no entity with id '+id);
const d = await view.doc(id);
const parts = view.gm ? {gm:await world.named('entity/'+id+'/gm')} :
  {known:C.knownMarkdown(C.mirrorContext(view.index),entry,view.k?.snippets ?? [])};
return C.entityToMarkdown(C.mirrorContext(view.index),d,true,parts);
}
```

For player field snippets pass their formatted values in `parts.known` and use the unmerged public doc for export to avoid labeling snapshots published. Reuse Task 6's player serializer. Use `propose_edit` for full Markdown including gm and fences. Keep `propose_page` public-only and reject private fences there. Describe the separation in `worldPrompt`. No changes to proposal storage.

Extend `Store` in engine.ts with `named` and `createTableEntity` in its Pick. In `draft` use the following private copies alongside the existing docs map. Seed the draft lookup index with entries from the cloned gm-index. Keep the actual visibility target separately, mirroring private entry changes into the draft lookup only. Never copy those entries into the live public index.

```ts
const side = new Map<string,Y.Doc>();
async function named(key:string) {
  if (!side.has(key)) side.set(key,clone(await world.named(key)));
  return side.get(key)!;
}
const hidden = await named('gm-index');
for (const e of C.listEntries(hidden)) if (!C.getEntry(index,e.id)) C.putEntry(index,e);
async function createTableEntity(type:string,name:string) {
  const {entry,doc} = C.createTableEntity(index,hidden,type,name);
  docs.set(entry.id,doc);
  C.putEntry(index,entry);
  return doc;
}
```

In `execute` resolve the owning index by id with `getEntry(store.index,id) ? store.index : await store.named('gm-index')` for rename/existence, and build the manager lookup for field validation, pins and Markdown. For creation use `store.createTableEntity` and for create/edit/draft.markdown pass `{gm:await store.named('entity/'+C.entityMeta(doc).id+'/gm')}`. Recompute the union after creation. Reuse the existing `execute`, `previewOp`, `applyOp` and stale-base checks.

- [ ] **Step 3: Mount UI and bind real documents**

Export `ViewAs({ctx}:{ctx:Context})`, `Reveals({ctx,entry,doc,gm}:{ctx:Context;entry:C.IndexEntry;doc:Y.Doc;gm:Y.Doc})` and `KnownBox({ctx,snippets}:{ctx:Context;snippets:C.Snippet[]})` from secrets.tsx. Add `audience`, `view:TableView`, `preview:boolean`, `members:Member[]` and `setAudience(v:C.Audience):void` to Context. Load members on connect, focus and before sharing. Only synced managers see chosen-player actions. Use the following integration checklist.

- Workspace header mounts ViewAs with accessible name View as and options GM, player usernames and Viewer. Clear selections, tabs, drawers, results, open maps and chat on switch. Remount keyed by role and user id. Keep switcher available to the actual manager. Gate `can`, keyboard actions, editor writes, mirror import and `useMcp` on preview. Pass the effective restricted flag to Body. Use `view.entries` before existing time filters, `view.index` for resolver and names and `view.doc` for Page. Rebuild on local edits and replica notifications. Never display old data while loading the next audience.
- Workspace New entity, maps, `CardView.keepNpc` and file imports call `world.createTableEntity`. Remove Keep's confirmation. Mark secret entries with a lock and Secret. Page header exposes Reveal to everyone or Make secret again via `setPublic`. Warn that recipients keep delivered copies before hiding. Use tableView.backlinks even for restricted readers and filter all source names by visible ids.
- Settings type editor adds GM only checkbox to Add field and lists these definitions for managers. Page infobox filters by `!f.gmOnly || page.gm || Object.hasOwn(page.fields,f.id)`. Label private and known rows. Known fields and snapshots are read-only. Published values use normal public editing. For dated private edits make a detached entity with copied meta and GM fields, run existing `correctAt`, `recordChange` or `endValueAt` there, then `setField(view.index,doc,f.id,getFieldValues(copy)[f.id] ?? null,gm)`. Never edit public data as a staging step.
- Extract `RichBody({ctx,fragment,writable,label,onEditor})` from Body, with `fragment:Y.XmlFragment`, `writable:()=>boolean`, `label:string`, `onEditor?:(editor:Editor|null)=>void`. Keep mention node, decorations and Collaboration. Use the live writable predicate for both editor and transaction guard. Mount GM only below public Body, KnownBox below it for player text. Give private blocks a distinct border and visible label. Scope old desktop `.tiptap` locators to the public editor via `[data-body="public"]` when both are mounted.
- Reveals mounts next to field, GM editor and entity title. For arbitrary text selection use ProseMirror's selected slice, keeping parent blocks. Convert supported TipTap nodes to Yjs without copying unselected content. Save the original selection before opening the chooser. Abort on document change. Use the following in secrets.tsx with `Node as PMNode` from `@tiptap/pm/model` and `Editor` from `@tiptap/core`.

```ts
function selection(editor:Editor) {
  const {doc,selection:{from,to,empty}} = editor.state;
  if (empty) throw Error('Select text first');
  const body = new Y.Doc().getXmlFragment('body');
  function copy(node:PMNode):Y.XmlElement|Y.XmlText {
    if (node.isText) {
      const t = new Y.XmlText();
      t.applyDelta([{insert:node.text!,attributes:Object.fromEntries(node.marks.map(m=>[m.type.name,m.attrs]))}]);
      return t;
    }
    const e = new Y.XmlElement<Record<string,any>>(node.type.name);
    for (const [key,x] of Object.entries(node.attrs)) if (x!=null) e.setAttribute(key,x);
    node.forEach(child=>e.push([copy(child)]));
    return e;
  }
  doc.slice(from,to,true).content.forEach(n=>body.push([copy(n)]));
  const check = () => {
    if (editor.isDestroyed || editor.state.doc!==doc || !editor.isEditable) throw Error('Select again');
  };
  return {body,check,cut:()=>editor.view.dispatch(editor.state.tr.deleteRange(from,to))};
}
```

Call `check()` immediately before synchronous `publishText`. For selected recipients pass the selection or full GM body to `share` without cutting. For a secret page disclose an entity snapshot to each recipient before offering a field grant. Show Revealed to with username, kind, timestamp, Update reveal for changed field/entity hashes, Remove with warning that the recipient may have copied it. Refresh after each acknowledgement. Show per-recipient failures without re-sending successful text snippets.

- [ ] **Step 4: Verify and document** — `pnpm --filter @worldstack/ai test && pnpm typecheck && pnpm --filter @worldstack/desktop e2e`. Expect local GM editing, private Keep, unchanged preview draft, viewer denial and existing desktop walk green. Document server-first upgrade, snapshot limits, public type hints and old-copy warning in both docs. Task 11 supplies the full cross-phase walk.

---

## Phase 9b — Sessions, run mode and journal


### Task 8: Install Session lazily and finish into Recap and journal

**Files:**
- Create: `packages/core/src/sessions.ts`, `packages/core/test/sessions.test.ts`
- Modify: `packages/core/src/{templates,types,links,index}.ts`, `packages/storage/src/world-store.ts`, `packages/storage/test/world-store.test.ts`

- [ ] **Step 1: Create sessions.test.ts**

```ts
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
```

- [ ] **Step 2: Implement the Session helpers**

Export `SESSION_TEMPLATE:NewTypeDef` in templates.ts outside DEFAULT_TEMPLATES. Follow the fixed-id pattern of `ensureMapType`. Define both `SESSION_TYPE` and `ensureSessionType` in templates.ts, importing `getType` and `insertType` from types.ts. Keep fixed field ids on concurrent installation by adding optional `ids?:readonly string[]` to `insertType`, overriding each detached field's id before `arr.push` (use the four UUIDs ending 003–006 with the same prefix as SESSION_TYPE).

```ts
export const SESSION_TYPE = '019b1234-57ab-7000-8000-000000000002';
export const SESSION_TEMPLATE:NewTypeDef = {name:'Session',icon:'book-open',color:'#704835',fields:[
  {label:'Number',kind:'number'},{label:'Real date',kind:'text'},
  {label:'In-world date',kind:'date'},{label:'Attendees',kind:'link',options:{many:true}}
]};
export function ensureSessionType(index:Y.Doc) {
  return getType(index,SESSION_TYPE) ?? insertType(index,SESSION_TEMPLATE,SESSION_TYPE,
    [3,4,5,6].map(n=>SESSION_TYPE.slice(0,-1)+n));
}
```

In `links.ts` extract the existing `walk` closure from `extractLinks` as `export function mentions(body:Y.XmlFragment):string[]` with its own Set, `walk(body)` and `return [...out]`. Replace the former call with `for (const id of mentions(entityBody(doc))) out.add(id)`. In sessions.ts:

```ts
import * as Y from 'yjs';
import {entityBody,entityMeta,getFieldValues,setField} from './entity.js';
import {getType} from './types.js';
import {SESSION_TYPE} from './templates.js';
import type {TypeDef} from './schema.js';
import {appendRich} from './reveals.js';

function key(t:TypeDef,label:string) {
  const f = t.fields.find(f=>f.label===label);
  if (!f) throw Error('Missing Session field '+label);
  return f.id;
}
export function nextNumber(docs:Y.Doc[],t:TypeDef) {
  const id = key(t,'Number');
  return docs.reduce((max,d)=>{
    const n = getFieldValues(d)[id];
    return typeof n==='number' && Number.isSafeInteger(n) ? Math.max(n,max) : max;
  },0)+1;
}
export function seedSession(index:Y.Doc,d:Y.Doc,n:number,date:string) {
  const t = getType(index,SESSION_TYPE)!;
  setField(index,d,key(t,'Number'),n);
  setField(index,d,key(t,'Real date'),date);
}
export function insertNpc(scratch:Y.XmlFragment,id:string) {
  const p = new Y.XmlElement('paragraph'), mention = new Y.XmlElement('mention');
  mention.setAttribute('entityId',id);
  p.insert(0,[mention]);
  scratch.insert(scratch.length,[p]);
}
export function endSession(index:Y.Doc,d:Y.Doc,g:Y.Doc,j:Y.Doc) {
  if (entityMeta(d).typeId!==SESSION_TYPE) throw Error('Open a session');
  const t = getType(index,SESSION_TYPE)!, fields = getFieldValues(d);
  const n = fields[key(t,'Number')], date = fields[key(t,'Real date')];
  if (!Number.isSafeInteger(n) || typeof date!=='string' || !/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)
    throw Error('Enter a session number and ISO real date');
  const heading = new Y.XmlElement<Record<string,any>>('heading');
  heading.setAttribute('level',2);
  heading.insert(0,[new Y.XmlText('Session '+n+' · '+date)]);
  const scratch = g.getXmlFragment('scratch');
  appendRich(entityBody(d),scratch);
  entityBody(j).insert(entityBody(j).length,[heading]);
  scratch.delete(0,scratch.length);
}
```

Expose `WorldStore.finishSession(id:string):Promise<void>`. Load all live documents first. Reuse Task 3's grouped commit, with its queue and persistence barrier. Import core endSession. Check that the session is public before writing. Disable a second submission until the dialog closes.

```ts
async finishSession(id:string) {
  const key = 'entity/'+id;
  const [d,g,j] = await Promise.all([this.entity(id),this.named(key+'/gm'),this.named('journal')]);
  if (!getEntry(this.index,id)) throw new StorageError('Reveal the session first');
  await this.#commitDocs([[key,d],[key+'/gm',g],['journal',j]],([a,b,c])=>
    endSession(this.index,a!,b!,c!));
  this.#indexer.schedule(id);
}
```

- [ ] **Step 3: Append storage coverage**

```ts
it('persists all three end-session documents together',async()=>{
  const C = await import('@worldstack/core');
  const {world:w,dir} = await newWorld();
  const t = C.ensureSessionType(w.index);
  const d = await w.createTableEntity(t.id,'Session 1','public');
  C.seedSession(w.index,d,1,'2026-12-16');
  const id = entityMeta(d).id, key = 'entity/'+id+'/gm';
  C.insertNpc((await w.named(key)).getXmlFragment('scratch'),'friend');
  await w.finishSession(id);
  await w.close();
  const r = await WorldStore.open(dir,nodePlatform,quiet);
  expect(C.mentions(entityBody(await r.entity(id)))).toEqual(['friend']);
  expect((await r.named(key)).getXmlFragment('scratch').length).toBe(0);
  expect(entityBody(await r.named('journal')).toString()).toContain('Session 1');
  await r.close();
});
```

Run `pnpm --filter @worldstack/core test && pnpm --filter @worldstack/storage test && pnpm typecheck`. Expect one installed type, preserved Prep and a durable journal heading.

### Task 9: Mount Sessions, Run and Journal

**Files:**
- Create: `packages/ui/src/sessions.tsx`
- Modify: `packages/storage/src/world-store.ts`
- Modify: `packages/ui/src/{workspace,page,body}.tsx`, `packages/ui/src/style.css`, `apps/desktop/README.md`, `docs/HANDOFF.md`

- [ ] **Step 1: Wire the navigator and page**

Export `Sessions({ctx}:{ctx:Context})`, `Journal({ctx}:{ctx:Context})` and `RunSession({ctx,doc,gm}:{ctx:Context;doc:Y.Doc;gm:Y.Doc})`. Mount Sessions and Journal as workspace destinations. Only an actual writable manager opening Sessions calls `ensureSessionType`. Other roles list existing visible sessions. Exclude Session from generic NPC creation. Route generic Session creation to New session, including template selection. In WorldStore's authoring method recognize `SESSION_TYPE` for AI and imported sessions too. Pre-fill before applying supplied values. In New session:

```ts
const t = C.ensureSessionType(ctx.world.index);
const {docs,failed} = await ctx.world.entityDocsOfType(t.id);
if (failed.length) throw Error('Cannot number sessions until all sessions load');
const n = C.nextNumber(docs,t);
const now = new Date();
const date = new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
const d = await ctx.world.createTableEntity(t.id,'Session '+n,'public');
C.seedSession(ctx.world.index,d,n,date);
ctx.visit(C.entityMeta(d).id);
```

Use a date input labeled Real date. Label bodies Recap and Prep. Partition incoming ids from `view.backlinks` by source `typeId===C.SESSION_TYPE` into Sessions and other links. Render each once. Journal opens `world.named('journal')` in RichBody. Gate by writable world, no preview and `!sync || sync.canWrite('journal')`. Viewer reads. Keep mentions available.

- [ ] **Step 2: Bind Run**

Show Run only to writable managers on a session. Render Prep left, unique `C.mentions(C.entityBody(gm))` resolved through view.entries right. Call existing `openPage(id,true)` in workspace.tsx for Spread, retaining Run on the left. On small screens keep the existing one-pane fallback. Bind Scratch to `gm.getXmlFragment('scratch')`. Mount a Quick NPC button and a scoped keydown listener, prevent default on Ctrl+Shift+N, ignore repeat and unregister on exit. On name/type submit call `world.createTableEntity(type,name)` then `C.insertNpc(scratch,C.entityMeta(npc).id)`. Offer one-click Reveal through setPublic. Warn about names typed in public Recap. Secret mentions carry ids only.

End session opens a dialog with Finish session and Cancel. Explain that scratch becomes public. On Finish call `world.finishSession(id)`, exit Run, then offer a separate Advance campaign date action when a calendar exists. Parse the proposed date with `parseDate` in `packages/core/src/parse-date.ts` using `defaultCalendar` and `campaignDate`. Reject invalid or non-advancing days. Call `setCampaignDate(index,date)` in `packages/core/src/calendars.ts` only on confirmation. Skipping and date errors never repeat Finish.

- [ ] **Step 3: Verify** — `pnpm --filter @worldstack/core test && pnpm typecheck && pnpm --filter @worldstack/desktop e2e`. Expect green. Manually check Quick NPC, Prep mentions in Spread, public Recap and player journal edits. Record shortcut, public confirmation and date behavior in both docs.

---

## Phase 9c — Player characters and notes

### Task 10: Assign characters, pin them and share notes by consent

**Files:**
- Modify: `packages/core/src/audience.ts`, `packages/core/test/audience.test.ts`, `packages/sync-client/src/sync.ts`, `packages/sync-client/test/sync.test.ts`
- Create: `packages/ui/src/notes.tsx`
- Modify: `packages/ui/src/{workspace,page}.tsx`, `packages/ui/src/style.css`

- [ ] **Step 1: Append core and sync-client tests respectively**

```ts
it('assigns current players once and pins only their entries',()=>{
  const i = new Y.Doc();
  const t = C.addType(i,{name:'Hero',icon:'',color:'',fields:[]});
  const a = C.createEntity(i,t.id,'A').entry, b = C.createEntity(i,t.id,'B').entry;
  C.assign(i,b.id,['p','p'],['p']);
  const rows = C.listEntries(i);
  expect(rows[1]!.owners).toEqual(['p']);
  expect(C.pinned(rows,{role:'player',userId:'p'}).map(e=>e.id)).toEqual([b.id,a.id]);
  expect(C.pinned(rows,{role:'viewer'})).toEqual(rows);
  expect(()=>C.assign(i,b.id,['gm'],['p'])).toThrow();
  C.assign(i,b.id,[],['p']);
  expect(C.getEntry(i,b.id)?.owners).toEqual([]);
});
```

```ts
it('assigns public edits, shares notes read-only and withdraws access',async()=>{
  const C = await import('@worldstack/core');
  const t = await setup(), p = await t.invite('player');
  const player = await t.join(p,'player-cache'), uid = p.userId!;
  const key = 'notes/'+uid, entity = 'entity/'+t.entity;
  expect(player.canWrite(entity)).toBe(false);
  C.assign(t.store.index,t.entity,[uid],[uid]);
  await until(async()=>{
    await t.sync.syncNow(); await player.syncNow();
    return player.canWrite(entity);
  },10000);
  expect(player.canWrite(entity+'/gm')).toBe(false);
  expect(player.canWrite(key)).toBe(true);
  expect(t.sync.canWrite(key)).toBe(false);
  const notes = await player.store.named(key);
  C.entityBody(notes).insert(0,C.markdownToBody('Lantern',C.mirrorContext(player.store.index)));
  await player.store.flush();
  await player.syncNow();
  expect((await t.sync.members()).find(m=>m.userId===uid)?.notesShared).toBe(false);
  await player.shareNotes(true);
  await until(async()=>{
    await t.sync.syncNow();
    return C.entityBody(await t.store.named(key)).toString().includes('Lantern');
  },10000);
  await player.shareNotes(false);
  expect((await t.sync.members()).find(m=>m.userId===uid)?.notesShared).toBe(false);
  C.assign(t.store.index,t.entity,[],[uid]);
  await until(async()=>{
    await t.sync.syncNow(); await player.syncNow();
    return !player.canWrite(entity);
  },10000);
});
```

- [ ] **Step 2: Implement assignment and member settings**

```ts
export function assign(index:Y.Doc,id:string,ids:string[],players:string[]) {
  const e = index.getMap<Y.Map<unknown>>('entities').get(id);
  if (!e || ids.some(uid=>!players.includes(uid))) throw Error('Refresh players and entity');
  e.set('owners',[...new Set(ids)]);
}
export function pinned(entries:IndexEntry[],v:Audience) {
  if (v.role!=='player') return entries;
  const rank = (e:IndexEntry)=>Number(e.owners.includes(v.userId));
  return entries.slice().sort((a,b)=>rank(b)-rank(a));
}
```

```ts
async shareNotes(notesShared:boolean):Promise<void> {
  if (!this.canWrite('notes/'+this.userId)) throw Error('Notes unavailable');
  const r = await this.session.request('/api/worlds/'+this.id+'/me',{
    method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({notesShared})
  });
  if (!r.ok || (await r.json()).notesShared!==notesShared) throw Error('Sharing setting was not saved');
}
```

On ownership changes refresh active channels whose initial write access changed. Reopen using the existing committed replica and `#document` after closing the old channel, so a connection previously marked read-only can start sending. Recheck `canWrite` on every editor transaction, including journal and notes. No client-side role can substitute for server authorization.

- [ ] **Step 3: Mount the controls**

In notes.tsx export `PlayedBy({ctx,id}:{ctx:Context;id:string})` and `Notes({ctx,userId}:{ctx:Context;userId:string})`. Page infobox shows Played by for synced writable managers, multiple current players only. Use `assign` on the owning entry. Explain that assignment on a secret entry takes effect upon publication. In Workspace render pinned public characters as a single leading group, removing them from ordinary groups after date/search filtering. Apply the same grouping in player preview.

Show Notes to owner, GM and player outside preview. Bind RichBody with mentions to `notes/<sync.userId>` or `notes/local` offline in unbound worlds. Exclude `notes/local` from `#scan` when putting a local world online. Only the actual author edits. Initialize GM can read my notes from members, default unchecked until confirmed. Disable during PUT, revert on failure. For managers list only shared players under username. Re-fetch before opening and on focus and sync refresh, close and unmount on withdrawal, sign-out or failed verification. Never infer consent from cached documents. Shared notes are read-only even for owner. Exclude notes from assistant, mirror, search and backlinks.

- [ ] **Step 4: Verify** — `pnpm --filter @worldstack/core test && pnpm --filter @worldstack/sync-client test && pnpm typecheck`. Expect ownership and consent transitions green. Verify viewer has no Notes destination.


### Task 11: Exercise the desktop against a temporary synced world

**Files:**
- Modify: `apps/desktop/src/main.tsx`, `apps/desktop/test/editor.spec.ts`, `apps/desktop/README.md`, `docs/HANDOFF.md`

- [ ] **Step 1: Reuse the editor.spec.ts browser harness**

Extract the existing block from `const root = await mkdtemp` through the end of `page.exposeFunction('testStorage', ...)` into `async function browserFolder(page:import('@playwright/test').Page)`. Return `{root,dbs,errors,get dir(){return dir},set dir(v:string){dir=v},set failing(v:boolean){failing=v}}`. In the first test use `const folder = await browserFolder(page)`, destructure root/dbs/errors and qualify remaining dir and failing references as folder properties. Keep its AI/rules scripts and cleanup. The new walk needs neither fake AI nor rules.

In main.tsx keep native invoke unchanged. Use a fresh in-memory keychain per browser page and browser fetch only outside Tauri. Playwright forwards only requests for the temporary loopback origin. No real account or saved secrets are involved.

```tsx
const browserSlots = new Map<string,Parameters<Keychain['write']>[1]>();
const browserKeys:Keychain = {
  async read(k) { return browserSlots.get(k); },
  async write(k,v) { browserSlots.set(k,v); }
};
const ports = isTauri() ? {keychain,send} : {keychain:browserKeys,send:window.fetch.bind(window)};
createRoot(document.getElementById('root')!).render(
  <App {...{platform,choose,onClose,ai,mcp,rules,...ports}} />
);
```

- [ ] **Step 2: Append the full walk**

Use the button names below for the entity and per-field chooser. Give the infobox value an accessible Motive label, the active Scratch contenteditable an aria-label and the journal container a named region. Refresh members on opening the chooser. Keep player preview navigation buttons named after the entry with status text outside the accessible name.

```ts
test('GM reveals to one player, previews and ends a session',async({page})=>{
  test.setTimeout(120_000);
  const {startServer,PASSWORD} = await import('../../server/test/sync-harness.js');
  const server = await startServer();
  const {root,dbs,errors} = await browserFolder(page);
  const origin = new URL(server.syncUrl.replace('ws:','http:')).origin;
  const click = (name:string)=>page.getByRole('button',{name,exact:true}).first().click();
  const named = (s:string)=>page.getByLabel(s,{exact:true});
  try {
    await page.route(origin+'/**',async route=>{
      const headers = {'access-control-allow-origin':'http://127.0.0.1:4173',
        'access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS',
        'access-control-allow-headers':route.request().headers()['access-control-request-headers'] ?? 'authorization,content-type'};
      if (route.request().method()==='OPTIONS') return route.fulfill({status:204,headers});
      const response = await route.fetch();
      await route.fulfill({response,headers:{...response.headers(),...headers}});
    });
    const owner = (await server.api('POST','/api/auth/register',{
      username:'keeper',password:PASSWORD,setupToken:'test-setup'
    })).json;
    await page.goto('/');
    await page.locator('input[name=server]').fill(origin);
    await page.getByPlaceholder('Username').fill('keeper');
    await page.getByPlaceholder('Password',{exact:true}).fill(PASSWORD);
    await click('Sign in or resume');
    await expect(page.getByText(origin,{exact:true})).toBeVisible();
    await page.getByText('Create a world',{exact:true}).click();
    await page.getByPlaceholder('World name').fill('Harbor');
    await named('Include starter types').uncheck();
    await click('Choose folder and create');
    await click('Types');
    await page.getByPlaceholder('Type name').fill('Agent');
    await click('Add type');
    await page.getByPlaceholder('Field name').fill('Motive');
    await named('GM only').check();
    await click('Add field');
    await click('Close');
    await click('Settings');
    await click('Put online');
    if (await page.getByRole('dialog').isVisible()) await click('Close');
    const worlds = async()=> (await server.api('GET','/api/worlds',undefined,owner.accessToken)).json;
    await expect.poll(async()=> (await worlds()).length).toBe(1);
    const id = (await worlds())[0].id;
    const token = (await server.api('POST','/api/worlds/'+id+'/invites',
      {role:'player'},owner.accessToken)).json.token;
    await server.api('POST','/api/auth/register',{username:'mara',password:PASSWORD,invite:token});
    await expect(page.getByText(/owner · online/).first()).toBeVisible({timeout:15000});
    await click('New entity');
    await named('Type').selectOption({label:'Agent'});
    await page.getByPlaceholder('Entity name').fill('Wren');
    await click('Create entity');
    await expect(named('Entity title')).toHaveValue('Wren');
    await expect(page.getByText('Secret',{exact:true}).first()).toBeVisible();
    await named('Motive').fill('Find the crown');
    await named('Motive').blur();
    for (const action of ['Reveal entity to players','Reveal Motive to players']) {
      await click(action);
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('mara',{exact:true}).check();
      await dialog.getByRole('button',{name:'Reveal',exact:true}).click();
      await expect(dialog).toHaveCount(0);
    }
    await named('View as').selectOption({label:'mara'});
    const wren = page.locator('nav').getByRole('button',{name:'Wren',exact:true});
    await wren.click();
    await expect(page.getByText('Known to you',{exact:true}).first()).toBeVisible();
    await expect(page.locator('aside').filter({hasText:'Find the crown'}).first()).toBeVisible();
    await expect(page.getByRole('button',{name:'New entity'})).toHaveCount(0);
    await named('View as').selectOption({label:'Viewer'});
    await expect(wren).toHaveCount(0);
    await expect(page.getByText('Find the crown')).toHaveCount(0);
    await named('View as').selectOption({label:'GM'});
    await click('Sessions');
    await click('New session');
    await named('Real date').fill('2026-12-16');
    await named('Real date').blur();
    await click('Run');
    await named('Scratch').fill('The bell rang.');
    await click('End session');
    await click('Finish session');
    await click('Skip date change');
    await expect(page.locator('[data-body="public"]')).toContainText('The bell rang.');
    await click('Journal');
    await expect(page.getByRole('region',{name:'Journal'})).toContainText('Session 1 · 2026-12-16');
    await page.getByTitle('Close world').click();
    await expect(page.getByText('Create a world',{exact:true})).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    for (const db of dbs.values()) await db.close().catch(()=>{});
    await server.stop();
    await rm(root,{recursive:true,force:true});
  }
});
```

- [ ] **Step 3: Run release checks and document results**

```bash
pnpm --filter @worldstack/core test
pnpm --filter @worldstack/storage test
pnpm --filter @worldstack/server test
pnpm --filter @worldstack/sync-client test
pnpm --filter @worldstack/ai test
pnpm typecheck
pnpm test
pnpm --filter @worldstack/desktop e2e
```

Expect zero type errors, no failing tests, and both browser walks green. Native tests retain their existing environment prerequisites. Update README and HANDOFF with verified results, permissions, local notes behavior, sharing withdrawal and the warning about retained copies. Remove stale “arrive with Plan 9” guidance. Manually check a second signed-in player, ownership loss while editing, shared notes withdrawal, sync reconnect, and date advancement.

---

## Self-review notes

- **Spec coverage**
  - GM roots, field shapes and page placement → Tasks 1, 2, 5, 7.
  - Existing public entities, new secret entries, Keep and Quick NPC → Tasks 1, 3, 6–9.
  - Whole reveal, re-hide and retained-copy warning → Tasks 1, 3, 7.
  - Union names, search, links, backlinks, player snapshot pages and AI access → Tasks 4, 6, 7.
  - Everyone text cut and field move, public flagged fields → Tasks 1, 2, 6, 7.
  - Chosen players, rich selections and whole section, field and entity snapshots, known roots → Tasks 2, 4, 7.
  - Reveal records, hash comparison, Update, text shortcut, Remove, warnings, online-only choices → Tasks 2, 5, 7.
  - Read-only GM/player/viewer switch and shared filters → Tasks 1, 4, 7, 11.
  - GM file round trip, private YAML, write-only known blocks and player folder → Task 6.
  - Assistant secret reads, private creation, GM edits and local proposals → Task 7.
  - Lazy Session template, four fields, numbering, public Recap and private Prep → Tasks 8, 9.
  - Run layout, mention extraction, Spread, shortcut, scratch, end, heading and calendar offer → Tasks 8, 9, 11.
  - Local and synced party journal permissions and Sessions backlinks → Tasks 4, 8, 9.
  - Played by, owner-only public editing for assigned players, pinned navigator → Tasks 5, 10.
  - Personal notes, mentions, consent default, member settings and read-only GM view → Task 10.
  - Core tests → Tasks 1, 2, 5, 6, 8, 10. Storage reload and projection → Tasks 3, 4, 6, 8. Server probe and ownership → Tasks 5, 10. Desktop walk → Task 11.
- **Open risks**
  - Cross-document sync is eventually consistent. Concurrent GMs can race a visibility change, update a grant twice, pick the same session number or finish twice. Test with two windows. Local transaction durability cannot impose a remote order.
  - Cached files, copied reveals, public mentions and already shared notes survive permission changes. A private field flag does not erase historical public data. A field-only reveal on a hidden entity needs an entity grant for navigation.
  - The server's `imageHashes` excludes GM-only field definitions. Published and known image references can lack downloadable bytes. Verify behavior before promising recipient image access. Map layers and private asset distribution need separate design.
  - Full scans of projected documents cost memory and time. Measure large campaigns. Exercise malformed fences, nested lists, formatted partial selections, dated blocks and simultaneous desktop edits. Keep the existing file conflict reporting.
  - The snippets and tests here are implementation instructions. No implementation, package tests, typecheck or desktop run was performed for this plan.

