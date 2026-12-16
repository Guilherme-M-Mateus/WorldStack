import { afterEach, expect, it } from 'vitest';
import { addType, assign, entityBody, markdownToBody, mirrorContext, entityMeta, getWorldMeta, renameEntity, setField } from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform as platform } from '@worldstack/storage/node';
import { PASSWORD, startServer, until } from '../../../apps/server/test/sync-harness.js';
import { Session, WorldSync, download, makeLocalCopy, putOnline } from '../src/index.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function setup(collision = false) {
  const server = await startServer();
  cleanup.push(() => server.stop());
  const base = new URL(server.syncUrl.replace('ws:', 'http:')).origin;
  const dir = (slot: string) => server.dir + '/' + slot;
  async function window(slot: string) {
    const session = await Session.open(base, slot, { read: async () => undefined, write: async () => {} });
    cleanup.push(() => session.close());
    return session;
  }
  const owner = await window('owner');
  await owner.register({ username: 'owner', password: PASSWORD, setupToken: 'test-setup' });
  const store = await WorldStore.create(dir('local'), { name: 'Isles' }, platform);
  cleanup.push(() => store.close());
  const type = addType(store.index, { name: 'Hero', icon: '', color: '', fields: [{ label: 'Portrait', kind: 'image' }] });
  const hero = await store.createEntity(type.id, 'Sam');
  const entity = entityMeta(hero).id;
  const portrait = await store.putAsset(new Uint8Array([10, 20]), 'png');
  const secret = await store.putAsset(new Uint8Array([30]), 'jpg');
  setField(store.index, hero, type.fields[0]!.id, portrait);
  const old = getWorldMeta(store.index).id;
  if (collision) await server.api('POST', '/api/worlds', { id: old, name: 'Other' }, await owner.token());
  const sync = await putOnline(owner, store);
  cleanup.push(sync.stop);
  const id = sync.id;
  const path = '/api/worlds/' + id;
  async function invite(role: string) {
    const session = await window(role);
    const invite = (await server.api('POST', path + '/invites', { role }, await owner.token())).json.token;
    await session.register({ username: role + 'user', password: PASSWORD, invite });
    return session;
  }
  async function join(session: Session, slot: string) {
    const other = await download(session, id, dir(slot), platform);
    cleanup.push(() => other.store.close(), other.stop);
    return other;
  }
  return { server, dir, owner, store, sync, hero, entity, portrait, secret, id, old, path, invite, join, type };
}

it('rekeys on collision and downloads a detached copy with indexed entities and assets', async () => {
  const t = await setup(true);
  expect(t.id).not.toBe(t.old);
  const copy = await makeLocalCopy(t.owner, t.id, t.dir('copy'), platform);
  cleanup.push(() => copy.close());
  expect(getWorldMeta(copy.index).id).not.toBe(t.id);
  expect(await copy.syncBinding()).toBeUndefined();
  expect(await copy.readAsset(t.secret)).toEqual(new Uint8Array([30]));
  expect((await copy.search('Sam'))[0]?.id).toBe(t.entity);
  renameEntity(copy.index, await copy.entity(t.entity), 'Copy');
  expect(entityMeta(t.hero).name).toBe('Sam');
});

it('merges offline changes, streams open documents and catches up released entities', async () => {
  const t = await setup();
  const gm = await t.invite('gm');
  const other = await t.join(gm, 'remote');
  const hero = await other.store.entity(t.entity);
  await other.syncNow();
  renameEntity(t.store.index, t.hero, 'Aria');
  await until(() => entityMeta(hero).name === 'Aria');
  other.stop();
  renameEntity(other.store.index, hero, 'Offline');
  t.store.index.getMap('meta').set('description', 'Remote');
  await t.store.flush();
  const resumed = await WorldSync.attach(gm, other.store);
  cleanup.push(resumed.stop);
  await resumed.syncNow();
  await until(() => entityMeta(t.hero).name === 'Offline');
  expect(getWorldMeta(other.store.index).description).toBe('Remote');
  other.store.releaseEntity(t.entity);
  renameEntity(t.store.index, t.hero, 'Again');
  await until(() => t.sync.pending === 0);
  await resumed.syncNow();
  expect(entityMeta(await other.store.entity(t.entity)).name).toBe('Again');
});

it('limits viewers to public images and turns the cache read-only after removal', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  const other = await t.join(viewer, 'view');
  expect(await other.store.readAsset(t.portrait)).toEqual(new Uint8Array([10, 20]));
  expect(await other.store.assetPath(t.secret)).toBeUndefined();
  expect(other.canWrite('entity/' + t.entity)).toBe(false);
  const assets = t.path + '/assets';
  expect((await viewer.request(assets)).status).toBe(403);
  expect((await viewer.request(assets + '/' + t.secret + '?entity=' + t.entity)).status).toBe(404);
  expect((await viewer.request(assets + '/' + t.secret, {
    method: 'PUT', body: new Uint8Array([30]), headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': 'png' },
  })).status).toBe(403);
  await t.owner.request(t.path + '/members/' + viewer.userId, { method: 'DELETE' });
  await until(() => other.state === 'revoked', 5000);
  expect(other.store.access).toBe('readonly');
}, 10000);

it('stops after rejection and does not reconnect the rejected cache', async () => {
  const t = await setup();
  t.hero.getMap('meta').set('name', 9);
  await until(() => t.sync.state === 'rejected');
  expect(String(t.sync.error)).toContain('name');
  await expect(WorldSync.attach(t.owner, t.store)).rejects.toThrow();
});

it('keeps new entities available after the socket resets', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  const other = await t.join(viewer, 'view');
  t.server.sync.onSessionsRevoked(t.owner.userId!); // close the socket without expiring the HTTP session
  const newHero = await t.store.createEntity(t.type.id, 'Dana');
  const id = entityMeta(newHero).id;
  await t.store.flush();
  await t.sync.syncNow();
  await until(() => other.store.index.getMap('entities').has(id));
  await other.syncNow();
  expect(entityMeta(await other.store.entity(id)).name).toBe('Dana');
  await t.store.trashEntity(id);
  await until(() => !other.store.index.getMap('entities').has(id));
  expect(await other.store.search('Dana')).toEqual([]);
}, 15000);

it('checks asset content, role, visibility and idempotent transfer', async () => {
  const t = await setup();
  const url = t.path + '/assets/' + t.portrait;
  const put = (data: number[], ext: string) => t.owner.request(url, {
    method: 'PUT', body: new Uint8Array(data), headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': ext },
  });
  expect((await put([1], 'png')).status).toBe(400);
  expect((await put([10, 20], '../png')).status).toBe(400);
  expect((await put([10, 20], 'jpg')).status).toBe(204);
  const response = await t.owner.request(url);
  expect(response.headers.get('x-asset-extension')).toBe('png');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  const player = await t.invite('player');
  const ref = url + '?entity=' + t.entity;
  expect((await player.request(ref)).status).toBe(200);
  expect((await player.request(url)).status).toBe(404);
  await t.store.trashEntity(t.entity);
  await t.store.flush();
  await until(async () => (await player.request(ref)).status === 404);
});

it('allows owned edits but only GMs can introduce a new image', async () => {
  const t = await setup();
  const player = await t.invite('player');
  t.store.index.getMap('entities').get(t.entity).set('owners', [player.userId]);
  await t.store.flush();
  await t.sync.syncNow();
  const other = await t.join(player, 'player');
  const hero = await other.store.entity(t.entity);
  await other.syncNow();
  expect(other.canWrite('entity/' + t.entity)).toBe(true);
  renameEntity(other.store.index, hero, 'Mara');
  await until(() => entityMeta(t.hero).name === 'Mara');
  setField(other.store.index, hero, t.type.fields[0]!.id, t.secret);
  await until(() => other.state === 'rejected');
  expect((await player.request(t.path + '/assets/' + t.secret + '?entity=' + t.entity)).status).toBe(404);
});

it('prevents attaching a cache as another user and persists ancillary documents', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  await expect(WorldSync.attach(viewer, t.store)).rejects.toThrow('Wrong server');
  const journal = t.server.connect(t.id + '/journal', await t.owner.token());
  await journal.ready();
  journal.doc.getMap('entries').set('first', 'Story');
  await until(async () => await t.server.serverDoc(t.id + '/journal', d => d.getMap('entries').has('first')));
  await t.server.sync.flush(t.id);
  const other = await t.join(viewer, 'view');
  const doc = new (await import('yjs')).Doc();
  await other.store.loadReplica('journal', doc);
  expect(doc.getMap('entries').get('first')).toBe('Story');
  doc.destroy();
});

it('multiplexes two worlds over one socket and survives one world closing', async () => {
  const t = await setup();
  const next = await WorldStore.create(t.dir('second'), { name: 'West' }, platform);
  cleanup.push(() => next.close());
  const sync = await putOnline(t.owner, next);
  cleanup.push(sync.stop);
  const connections = (id: string) => t.server.sync.hocuspocus.documents.get(id + '/index')!.getConnections();
  const socket = connections(t.id)[0]!.socketId;
  expect(socket).toBeTruthy();
  expect(connections(sync.id)[0]!.socketId).toBe(socket);
  await next.close();
  expect(sync.state).toBe('stopped');
  await t.sync.syncNow();
  expect(connections(t.id)[0]!.socketId).toBe(socket);
});

it('resumes an interrupted upload without creating a second remote world', async () => {
  const t = await setup();
  const next = await WorldStore.create(t.dir('second'), { name: 'West' }, platform);
  cleanup.push(() => next.close());
  await next.putAsset(new Uint8Array([5]), 'jpg');
  const original = t.owner.request.bind(t.owner);
  t.owner.request = async (path, init) => init?.method === 'PUT' ? new Response(null, { status: 503 }) : original(path, init);
  await expect(putOnline(t.owner, next)).rejects.toThrow('upload failed');
  expect(await next.syncBinding()).toMatch(/^pending:/);
  t.owner.request = original;
  const sync = await WorldSync.attach(t.owner, next);
  cleanup.push(sync.stop);
  await sync.syncNow();
  expect(await next.syncBinding()).not.toMatch(/^pending:/);
  expect(await (await original('/api/worlds')).json()).toHaveLength(2);
});

it('checks downloaded bytes before writing the asset to disk', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  const original = viewer.request.bind(viewer);
  viewer.request = (path, init) => path.includes('/assets/')
    ? Promise.resolve(new Response('bad', { headers: { 'x-asset-extension': 'png' } })) : original(path, init);
  await expect(t.join(viewer, 'broken')).rejects.toThrow('hash mismatch');
  expect(await platform.fs.readdir(t.dir('broken/.worldstack/assets'))).toEqual([]);
});

it('rechecks write and asset permissions after a role change', async () => {
  const t = await setup();
  const gm = await t.invite('gm');
  const sync = await t.join(gm, 'gm');
  await t.owner.request(t.path + '/members/' + gm.userId, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }),
  });
  await until(() => sync.role === 'viewer' && sync.state === 'online', 7000);
  expect(sync.canWrite('index')).toBe(false);
  expect((await gm.request(t.path + '/assets')).status).toBe(403);
}, 10000);

it('downloads a missing file again without uploading the rest of the library', async () => {
  const t = await setup();
  const local = (await t.store.assetPath(t.secret))!;
  await platform.fs.remove(local);
  const original = t.owner.request.bind(t.owner);
  const transfers: string[] = [];
  t.owner.request = (path, init) => {
    if (path.includes('/assets/')) transfers.push((init?.method ?? 'GET') + ' ' + path);
    return original(path, init);
  };
  await t.sync.syncNow();
  expect(transfers).toEqual(['GET ' + t.path + '/assets/' + t.secret]);
  expect(await t.store.readAsset(t.secret)).toEqual(new Uint8Array([30]));
});

it('refuses oversized assets', async () => {
  const t = await setup();
  const result = await t.owner.request(t.path + '/assets/' + t.secret, {
    method: 'PUT', body: new Uint8Array(16 * 1024 * 1024 + 1),
    headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': 'dat' },
  });
  expect(result.status).toBe(413);
});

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

it('assigns public edits, shares notes read-only and withdraws access',async()=>{
  const t = await setup(), p = await t.invite('player');
  const player = await t.join(p,'player-cache'), uid = p.userId!;
  const key = 'notes/'+uid, entity = 'entity/'+t.entity;
  expect(player.canWrite(entity)).toBe(false);
  assign(t.store.index,t.entity,[uid],[uid]);
  await until(async()=>{
    await t.sync.syncNow(); await player.syncNow();
    return player.canWrite(entity);
  },10000);
  expect(player.canWrite(entity+'/gm')).toBe(false);
  expect(player.canWrite(key)).toBe(true);
  expect(t.sync.canWrite(key)).toBe(false);
  const notes = await player.store.named(key);
  entityBody(notes).insert(0,markdownToBody('Lantern',mirrorContext(player.store.index)));
  await player.store.flush();
  await player.syncNow();
  expect((await t.sync.members()).find(m=>m.userId===uid)?.notesShared).toBe(false);
  await player.shareNotes(true);
  await until(async()=>{
    await t.sync.syncNow();
    return entityBody(await t.store.named(key)).toString().includes('Lantern');
  },10000);
  await player.shareNotes(false);
  expect((await t.sync.members()).find(m=>m.userId===uid)?.notesShared).toBe(false);
  assign(t.store.index,t.entity,[],[uid]);
  await until(async()=>{
    await t.sync.syncNow(); await player.syncNow();
    return !player.canWrite(entity);
  },10000);
});
