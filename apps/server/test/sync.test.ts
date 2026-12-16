import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { addType, checkIndexDoc, createEntity, entityMeta, initWorld } from '@worldstack/core';
import { ACCESS_TTL_MS, MAX_DOC_BYTES } from '../src/index.js';
import { PASSWORD, gatedPlatform, startServer, until } from './sync-harness.js';
import type { StartOptions } from './sync-harness.js';

// counts validation runs; the real checks still run
vi.mock('@worldstack/core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@worldstack/core')>();
  return { ...core, checkIndexDoc: vi.fn(core.checkIndexDoc) };
});

const W = '01a27457-f324-753e-acab-59317b345dd6';
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
type Server = Awaited<ReturnType<typeof startServer>>;
let running: Server | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

/** A world on a server with an owner, a GM, a player who plays Aria, and a viewer. */
async function table(opts: StartOptions = {}) {
  const s = (running = await startServer(opts));
  const owner = (await s.api('POST', '/api/auth/register', { username: 'owner', password: PASSWORD, setupToken: 'test-setup' })).json;
  await s.api('POST', '/api/worlds', { id: W, name: 'Ashfall' }, owner.accessToken);
  const join = async (username: string, role: string) => {
    const invite = (await s.api('POST', `/api/worlds/${W}/invites`, { role }, owner.accessToken)).json.token;
    const r = (await s.api('POST', '/api/auth/register', { username, password: PASSWORD, invite })).json;
    return { token: r.accessToken as string, id: r.user.id as string };
  };
  const gm = await join('gamemaster', 'gm');
  const player = await join('mara', 'player');
  const viewer = await join('watcher', 'viewer');

  // the owner builds the world: an index with two characters, Aria played by the player
  const index = s.connect(`${W}/index`, owner.accessToken);
  await index.ready();
  initWorld(index.doc, { name: 'Ashfall' });
  const character = addType(index.doc, { name: 'Character', icon: '', color: '', fields: [{ label: 'Title', kind: 'text' }] });
  const aria = createEntity(index.doc, character.id, 'Aria');
  const corin = createEntity(index.doc, character.id, 'Corin');
  index.doc.getMap<Y.Map<unknown>>('entities').get(aria.entry.id)!.set('owners', [player.id]);
  for (const e of [aria, corin]) {
    const c = s.connect(`${W}/entity/${e.entry.id}`, owner.accessToken);
    await c.ready();
    Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(e.doc));
  }
  await until(async () => (await s.serverDoc(`${W}/entity/${corin.entry.id}`, (d) => d.getMap('meta').get('name'))) === 'Corin');
  return { s, ownerIndex: index, owner: { token: owner.accessToken as string, id: owner.user.id as string }, gm, player, viewer, aria: aria.entry.id, corin: corin.entry.id, titleField: character.fields[0]!.id, typeId: character.id };
}

describe('sync basics', () => {
  it('syncs between clients and keeps documents across a server restart', async () => {
    const t = await table();
    const other = t.s.connect(`${W}/index`, t.gm.token);
    await other.ready();
    await until(() => other.doc.getMap('entities').size === 2);
    await t.s.sync.flush(W);
    const dir = t.s.dir;
    await t.s.stop(false);
    const again = (running = await startServer({ dataDir: dir }));
    expect(await again.serverDoc(`${W}/index`, (d) => d.getMap('entities').size)).toBe(2);
    expect(await again.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('meta').get('name'))).toBe('Corin');
  });

  it('refuses forged tokens, non-members and unknown document names', async () => {
    const t = await table();
    expect(await t.s.connect(`${W}/index`, 'forged').denied()).toBeTruthy();
    const stranger = (await t.s.api('PUT', '/api/admin/settings', { openSignup: true }, t.owner.token)) && (await t.s.api('POST', '/api/auth/register', { username: 'stranger', password: PASSWORD })).json.accessToken;
    expect(await t.s.connect(`${W}/index`, stranger).denied()).toBeTruthy();
    expect(await t.s.connect(`${W}/secrets`, t.owner.token).denied()).toBeTruthy();
  });
});

describe('access by role', () => {
  it('keeps GM secrets away from players and viewers', async () => {
    const t = await table();
    for (const who of [t.player, t.viewer]) {
      expect(await t.s.connect(`${W}/gm-index`, who.token).denied()).toBeTruthy();
      expect(await t.s.connect(`${W}/entity/${t.aria}/gm`, who.token).denied()).toBeTruthy();
    }
    await t.s.connect(`${W}/gm-index`, t.gm.token).ready();
  });

  it('gives each player only their own reveals and notes', async () => {
    const t = await table();
    await t.s.connect(`${W}/known/${t.player.id}`, t.player.token).ready();
    expect(await t.s.connect(`${W}/known/${t.viewer.id}`, t.player.token).denied()).toBeTruthy();
    expect(await t.s.connect(`${W}/notes/${t.gm.id}`, t.player.token).denied()).toBeTruthy();
    // players can read their reveals but not write them
    const known = t.s.connect(`${W}/known/${t.player.id}`, t.player.token);
    await known.ready();
    known.doc.getMap('x').set('forged', true);
    await settle();
    expect(await t.s.serverDoc(`${W}/known/${t.player.id}`, (d) => d.getMap('x').get('forged'))).toBeUndefined();
  });

  it('keeps entities that are not in the public index (secret ones) away from players and viewers', async () => {
    const t = await table();
    const secret = '11111111-2222-4333-8444-555555555555';
    const gm = t.s.connect(`${W}/entity/${secret}`, t.gm.token);
    await gm.ready();
    gm.doc.transact(() => {
      const meta = gm.doc.getMap('meta');
      meta.set('id', secret);
      meta.set('typeId', 'character');
      meta.set('name', 'The traitor');
    });
    await until(async () => (await t.s.serverDoc(`${W}/entity/${secret}`, (d) => d.getMap('meta').get('name'))) === 'The traitor');
    for (const who of [t.player, t.viewer]) expect(await t.s.connect(`${W}/entity/${secret}`, who.token).denied()).toBeTruthy();
  });

  it('disconnects players and viewers from an entity that leaves the public index', async () => {
    const t = await table();
    const reading = [t.player, t.viewer].map((who) => t.s.connect(`${W}/entity/${t.aria}`, who.token));
    for (const r of reading) await r.ready();
    const index = t.s.connect(`${W}/index`, t.gm.token);
    await index.ready();
    await until(() => index.doc.getMap('entities').size === 2);
    index.doc.getMap('entities').delete(t.aria);
    for (const r of reading) await until(() => r.failed !== undefined);
  });

  it('lets players read the index but not change it', async () => {
    const t = await table();
    const index = t.s.connect(`${W}/index`, t.player.token);
    await index.ready();
    await until(() => index.doc.getMap('entities').size === 2);
    index.doc.getMap('meta').set('name', 'Hacked');
    await settle();
    expect(await t.s.serverDoc(`${W}/index`, (d) => d.getMap('meta').get('name'))).toBe('Ashfall');
  });

  it('lets a player edit their own character but not someone else\'s', async () => {
    const t = await table();
    const mine = t.s.connect(`${W}/entity/${t.aria}`, t.player.token);
    await mine.ready();
    mine.doc.getMap('fields').set(t.titleField, 'Tide-Reader');
    await until(async () => (await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.getMap('fields').get(t.titleField))) === 'Tide-Reader');

    const theirs = t.s.connect(`${W}/entity/${t.corin}`, t.player.token);
    await theirs.ready();
    theirs.doc.getMap('fields').set(t.titleField, 'Fool');
    await settle();
    expect(await t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('fields').get(t.titleField))).toBeUndefined();
  });

  it('keeps a player reading someone else\'s character live, read-only, until it becomes theirs', async () => {
    const t = await table();
    const reading = t.s.connect(`${W}/entity/${t.corin}`, t.player.token);
    await reading.ready();
    const gm = t.s.connect(`${W}/entity/${t.corin}`, t.gm.token);
    await gm.ready();
    gm.doc.getMap('fields').set(t.titleField, 'Harbourmaster');
    await until(() => reading.doc.getMap('fields').get(t.titleField) === 'Harbourmaster');

    const writing = t.s.connect(`${W}/entity/${t.corin}`, t.player.token);
    await writing.ready();
    writing.doc.getMap('fields').set(t.titleField, 'Fool');
    await flushed(writing, gm);
    expect(await t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('fields').get(t.titleField))).toBe('Harbourmaster');
    expect(reading.provider.isAuthenticated && writing.provider.isAuthenticated).toBe(true);

    const index = t.s.connect(`${W}/index`, t.gm.token);
    await index.ready();
    await until(() => index.doc.getMap('entities').size === 2);
    index.doc.getMap<Y.Map<unknown>>('entities').get(t.corin)!.set('owners', [t.player.id]);
    await until(async () => (await t.s.serverDoc(`${W}/index`, (d) => JSON.stringify(d.getMap<Y.Map<unknown>>('entities').get(t.corin)!.get('owners')))) === JSON.stringify([t.player.id]));
    reading.doc.getMap('fields').set('other', 'Now mine');
    await until(async () => (await t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('fields').get('other'))) === 'Now mine');
  });

  it('checks ownership against the loaded index without opening it again', async () => {
    const t = await table(); // the owner keeps the index open
    const mine = t.s.connect(`${W}/entity/${t.aria}`, t.player.token);
    await mine.ready();
    const opened = vi.spyOn(t.s.sync.hocuspocus, 'openDirectConnection');
    mine.doc.getMap('fields').set(t.titleField, 'Tide-Reader');
    await until(async () => (await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.getMap('fields').get(t.titleField))) === 'Tide-Reader');
    expect(opened.mock.calls.map(([name]) => name).filter((name) => name === `${W}/index`)).toEqual([]);
  });

  it('stops a player editing a character the moment it is taken away', async () => {
    const t = await table();
    const mine = t.s.connect(`${W}/entity/${t.aria}`, t.player.token);
    await mine.ready();
    const gmIndex = t.s.connect(`${W}/index`, t.gm.token);
    await gmIndex.ready();
    await until(() => gmIndex.doc.getMap('entities').size === 2);
    gmIndex.doc.getMap<Y.Map<unknown>>('entities').get(t.aria)!.set('owners', []);
    await until(async () => (await t.s.serverDoc(`${W}/index`, (d) => JSON.stringify(d.getMap<Y.Map<unknown>>('entities').get(t.aria)!.get('owners')))) === '[]');
    mine.doc.getMap('fields').set(t.titleField, 'Usurper');
    await settle();
    expect(await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.getMap('fields').get(t.titleField))).toBeUndefined();
  });

  it('stops a player choosing their character\'s type while the server copy is still empty', async () => {
    const t = await table();
    const index = t.s.connect(`${W}/index`, t.gm.token);
    await index.ready();
    await until(() => index.doc.getMap('entities').size === 2);
    const id = '99999999-2222-4333-8444-555555555555';
    index.doc.transact(() => {
      const entry = new Y.Map<unknown>();
      index.doc.getMap('entities').set(id, entry);
      for (const [k, v] of Object.entries({ id, typeId: t.typeId, name: 'Newcomer', owners: [t.player.id] })) entry.set(k, v);
    });
    await until(async () => t.s.serverDoc(`${W}/index`, (d) => d.getMap('entities').has(id)));
    const write = async (typeId: string) => {
      const mine = t.s.connect(`${W}/entity/${id}`, t.player.token);
      await mine.ready();
      mine.doc.transact(() => {
        const meta = mine.doc.getMap('meta');
        meta.set('id', id);
        meta.set('typeId', typeId);
        meta.set('name', 'Newcomer');
      });
      return mine;
    };
    const bogus = await write('some-other-type');
    expect(await bogus.rejected()).toContain("can't change an entity's type");
    expect(await t.s.serverDoc(`${W}/entity/${id}`, (d) => d.getMap('meta').get('typeId'))).toBeUndefined();
    expect(await t.s.serverDoc(`${W}/index`, (d) => d.getMap<Y.Map<unknown>>('entities').get(id)!.get('typeId'))).toBe(t.typeId);
    await write(t.typeId);
    await until(async () => (await t.s.serverDoc(`${W}/entity/${id}`, (d) => d.getMap('meta').get('typeId'))) === t.typeId);
  });

  it('mirrors a player\'s rename of their character into the index', async () => {
    const t = await table();
    const mine = t.s.connect(`${W}/entity/${t.aria}`, t.player.token);
    await mine.ready();
    await until(() => entityMetaName(mine.doc) === 'Aria');
    mine.doc.getMap('meta').set('name', 'Aria Varn');
    await until(async () => (await t.s.serverDoc(`${W}/index`, (d) => d.getMap<Y.Map<unknown>>('entities').get(t.aria)!.get('name'))) === 'Aria Varn');
  });

  it('gives viewers read-only access to public docs', async () => {
    const t = await table();
    const journal = t.s.connect(`${W}/journal`, t.viewer.token);
    await journal.ready();
    journal.doc.getText('t').insert(0, 'graffiti');
    await settle();
    expect(await t.s.serverDoc(`${W}/journal`, (d) => d.getText('t').toString())).toBe('');
    expect(await t.s.connect(`${W}/notes/${t.viewer.id}`, t.viewer.token).denied()).toBeTruthy();
  });
});

type Client = ReturnType<Server['connect']>;
/**
 * Resolves once the server has handled everything `client` sent so far: a connection's messages are handled in
 * order and the provider sends document updates before presence, so seeing its presence mark relayed to `observer`
 * (on the same document) means its earlier updates were applied or dropped. Event-based, unlike a fixed sleep.
 */
async function flushed(client: Client, observer: Client): Promise<void> {
  const mark = String(Math.random());
  client.provider.flushPendingUpdates();
  client.provider.setAwarenessField('flushed', mark);
  await until(() => observer.provider.awareness!.getStates().get(client.doc.clientID)?.flushed === mark, 10_000);
}

const entityMetaName = (doc: Y.Doc) => {
  try {
    return entityMeta(doc).name;
  } catch {
    return undefined;
  }
};

describe('validating incoming updates', () => {
  it('rejects malformed changes from anyone, GMs included, and keeps the server copy intact', async () => {
    const t = await table();
    const index = t.s.connect(`${W}/index`, t.gm.token);
    await index.ready();
    index.doc.getMap('junk').set('x', 1);
    await settle();
    expect(await t.s.serverDoc(`${W}/index`, (d) => [...d.share.keys()].includes('junk'))).toBe(false);

    const entity = t.s.connect(`${W}/entity/${t.corin}`, t.gm.token);
    await entity.ready();
    entity.doc.getMap('meta').set('id', t.aria); // claiming to be another entity
    await settle();
    expect(await t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('meta').get('id'))).toBe(t.corin);
  });

  it('refuses updates that would wait for someone else\'s changes (pending structs) to apply unchecked later', async () => {
    const t = await table();
    const gm = t.s.connect(`${W}/entity/${t.aria}`, t.gm.token);
    await gm.ready();
    const mine = t.s.connect(`${W}/entity/${t.aria}`, t.player.token);
    await mine.ready();
    // the player crafts a change under the GM's client id, one clock past what the server has seen from it
    const state = await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => Y.encodeStateAsUpdate(d));
    const forged = new Y.Doc();
    forged.clientID = gm.doc.clientID;
    Y.applyUpdate(forged, state);
    forged.getMap('attention').set('x', 'gap'); // never sent: leaves a gap
    const sv = Y.encodeStateVector(forged);
    forged.getMap('meta').set('typeId', 'bogus-type');
    const full = Y.encodeStateAsUpdate(forged, sv);
    const deletions = Y.encodeStateAsUpdate(forged, Y.encodeStateVector(forged)).slice(1); // the update's delete set
    const update = new Uint8Array([...full.slice(0, full.length - deletions.length), 0]); // structs only, no deletions
    mine.provider.documentUpdateHandler(update, null);
    expect(await mine.rejected()).toContain('depends on changes');
    gm.doc.getMap('fields').set(t.titleField, 'GM edit'); // the GM's next clock fills the gap
    await until(async () => (await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.getMap('fields').get(t.titleField))) === 'GM edit');
    expect(await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.getMap('meta').get('typeId'))).toBe(t.typeId);
    expect(await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.store.pendingStructs)).toBeNull();
  });

  it('refuses pending structs in documents without structural checks (journal) too', async () => {
    const t = await table();
    const gm = t.s.connect(`${W}/journal`, t.gm.token);
    await gm.ready();
    gm.doc.getText('t').insert(0, 'Day 1. ');
    await until(async () => (await t.s.serverDoc(`${W}/journal`, (d) => d.getText('t').toString())) === 'Day 1. ');
    const mine = t.s.connect(`${W}/journal`, t.player.token);
    await mine.ready();
    const forged = new Y.Doc();
    forged.clientID = gm.doc.clientID; // the player writes as the GM, one step past what the server has seen
    Y.applyUpdate(forged, await t.s.serverDoc(`${W}/journal`, (d) => Y.encodeStateAsUpdate(d)));
    forged.getText('t').insert(7, 'gap'); // never sent
    const sv = Y.encodeStateVector(forged);
    forged.getText('t').insert(10, 'PLANTED');
    mine.provider.documentUpdateHandler(Y.encodeStateAsUpdate(forged, sv), null);
    expect(await mine.rejected()).toContain('depends on changes');
    gm.doc.getText('t').insert(7, 'Day 2.'); // the GM's next clock would have filled the gap
    await until(async () => (await t.s.serverDoc(`${W}/journal`, (d) => d.getText('t').toString())) === 'Day 1. Day 2.');
    expect(await t.s.serverDoc(`${W}/journal`, (d) => d.store.pendingStructs)).toBeNull();
  });

  it('refuses a journal update that builds on another client\'s text the server has not seen', async () => {
    const t = await table();
    const mine = t.s.connect(`${W}/journal`, t.player.token);
    await mine.ready();
    const a = new Y.Doc(); // someone else's client, never synced with the server
    a.getText('t').insert(0, 'secret');
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const sv = Y.encodeStateVector(b);
    b.getText('t').insert(3, 'X'); // its origin is an item of a's
    mine.provider.documentUpdateHandler(Y.encodeStateAsUpdate(b, sv), null);
    expect(await mine.rejected()).toContain('depends on changes');
    expect(await t.s.serverDoc(`${W}/journal`, (d) => d.store.pendingStructs)).toBeNull();
  });

  it('caps the rejection reason at 500 characters', async () => {
    const t = await table();
    const gm = t.s.connect(`${W}/entity/${t.aria}`, t.gm.token);
    await gm.ready();
    gm.doc.getArray('x'.repeat(2000)).push([1]); // the reason names the unknown root
    const reason = await gm.rejected();
    expect(reason.length).toBe(500);
    expect(reason.endsWith('…')).toBe(true);
  });

  it('applies nothing queued behind a refused update', async () => {
    const t = await table();
    const mine = t.s.connect(`${W}/entity/${t.aria}`, t.player.token);
    await mine.ready();
    const state = await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => Y.encodeStateAsUpdate(d));
    const edit = (write: (doc: Y.Doc) => void) => {
      const doc = new Y.Doc(); // its own client, so each update stands on its own
      Y.applyUpdate(doc, state);
      const sv = Y.encodeStateVector(doc);
      write(doc);
      return Y.encodeStateAsUpdate(doc, sv);
    };
    const refused = edit((d) => d.getMap('meta').set('typeId', 'bogus-type'));
    const behind = edit((d) => d.getMap('fields').set('other', 'sneaked in'));
    mine.provider.documentUpdateHandler(refused, null);
    mine.provider.documentUpdateHandler(behind, null); // sent at once: queued on the connection behind the refused one
    await mine.rejected();
    await settle();
    expect(await t.s.serverDoc(`${W}/entity/${t.aria}`, (d) => d.getMap('fields').get('other'))).toBeUndefined();
  });

  it('accepts ordinary GM edits', async () => {
    const t = await table();
    const entity = t.s.connect(`${W}/entity/${t.corin}`, t.gm.token);
    await entity.ready();
    entity.doc.getMap('fields').set(t.titleField, 'Harbourmaster');
    await until(async () => (await t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('fields').get(t.titleField))) === 'Harbourmaster');
  });
});

describe('shutdown', () => {
  it('closes every socket, refuses new ones, and unloads every document', async () => {
    const t = await table();
    const entity = t.s.connect(`${W}/entity/${t.corin}`, t.gm.token);
    await entity.ready();
    entity.doc.getMap('fields').set(t.titleField, 'Harbourmaster'); // leaves Hocuspocus a store pending for the doc
    await until(async () => (await t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('fields').get(t.titleField))) === 'Harbourmaster');
    const open = new WebSocket(t.s.syncUrl);
    await new Promise((r) => open.addEventListener('open', r));
    const closed = new Promise((r) => open.addEventListener('close', r));
    await t.s.sync.close();
    expect([...t.s.sync.hocuspocus.documents.keys()]).toEqual([]);
    await closed;
    const late = new WebSocket(t.s.syncUrl);
    expect(await new Promise((r) => {
      late.addEventListener('open', () => r('open'));
      late.addEventListener('error', () => r('refused'));
    })).toBe('refused');
  });

  it('unloads a document that was still loading when the server closed', async () => {
    let gate: Promise<void> | null = null;
    let release!: () => void;
    const t = await table({ platform: gatedPlatform(() => gate) });
    gate = new Promise((r) => (release = r));
    t.s.connect(`${W}/gm-index`, t.gm.token);
    await until(() => t.s.sync.hocuspocus.loadingDocuments.has(`${W}/gm-index`));
    const closing = t.s.sync.close();
    release();
    gate = null;
    await closing;
    expect([...t.s.sync.hocuspocus.documents.keys()]).toEqual([]);
  });
});

describe('presence', () => {
  it('ties presence to the signed-in user and drops oversized states', async () => {
    const t = await table();
    const viewer = t.s.connect(`${W}/index`, t.viewer.token);
    await viewer.ready();
    const gm = t.s.connect(`${W}/index`, t.gm.token);
    await gm.ready();
    const seen = () => [...gm.provider.awareness!.getStates().entries()].filter(([id]) => id === viewer.doc.clientID).map(([, st]) => st);
    viewer.provider.setAwarenessField('user', { id: t.owner.id, name: 'owner (GM)' });
    await until(() => seen().length === 1);
    expect(seen()[0]!.user).toEqual({ id: t.viewer.id });
    const cursors: unknown[] = [];
    gm.provider.awareness!.on('change', () => cursors.push(seen()[0]?.cursor));
    viewer.provider.setAwarenessField('cursor', 'y'.repeat(20_000));
    viewer.provider.setAwarenessField('cursor', 'small'); // sent after the big one: once it arrives, the big one was handled
    await until(() => seen()[0]?.cursor === 'small');
    expect(cursors.filter((c) => typeof c === 'string' && c.length > 100)).toEqual([]);
  });
});

describe('failures', () => {
  it('logs a failure to mirror an entity into the index instead of crashing', async () => {
    let failIndex = false;
    const t = await table({ platform: gatedPlatform((params) => (failIndex && params?.includes(`${W}/index`) ? Promise.reject(new Error('disk on fire')) : null)) });
    const entity = t.s.connect(`${W}/entity/${t.corin}`, t.gm.token);
    await entity.ready();
    t.ownerIndex.provider.destroy();
    await until(() => !t.s.sync.hocuspocus.documents.has(`${W}/index`));
    failIndex = true;
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      entity.doc.getMap('meta').set('name', 'Corin the Bold');
      await until(() => logged.mock.calls.some((args) => String(args).includes('disk on fire')));
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      logged.mockRestore();
    }
  });
});

describe('logging', () => {
  it('tells the client why its update was refused, closes that document, and logs at most once a minute per user', async () => {
    const t = await table();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let i = 0; i < 5; i++) {
        const index = t.s.connect(`${W}/index`, t.gm.token);
        await index.ready();
        index.doc.getMap('junk').set('x', i);
        expect(await index.rejected()).toContain('unexpected root "junk"');
        const open = [...t.s.sync.hocuspocus.documents.get(`${W}/index`)!.connections.keys()].map((c) => c.context.userId);
        expect(open).not.toContain(t.gm.id); // the document connection is closed (the socket stays)
      }
      const lines = [...errors.mock.calls, ...warnings.mock.calls].filter((args) => args.map(String).join(' ').includes('Rejected'));
      expect(lines).toHaveLength(1);
      expect(await t.s.serverDoc(`${W}/index`, (d) => [...d.share.keys()].includes('junk'))).toBe(false);
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
    }
  });
});

describe('limits', () => {
  it('spends no validation on updates from read-only connections', async () => {
    const t = await table();
    const index = t.s.connect(`${W}/index`, t.viewer.token);
    await index.ready();
    vi.mocked(checkIndexDoc).mockClear();
    for (let i = 0; i < 20; i++) {
      index.doc.getMap('meta').set('name', `spam ${i}`);
      index.provider.flushPendingUpdates();
    }
    await flushed(index, t.ownerIndex);
    expect(checkIndexDoc).not.toHaveBeenCalled();
  });

  it('accepts a big initial sync (offline edits) but caps incremental updates and the document size', async () => {
    const t = await table();
    const edits = new Y.Doc();
    edits.getMap('m').set('offline', 'x'.repeat(3_000_000)); // written before connecting: sent in sync step 2
    await t.s.connect(`${W}/journal`, t.gm.token, edits).ready();
    await until(async () => t.s.serverDoc(`${W}/journal`, (d) => d.getMap('m').has('offline')), 5000);

    const live = t.s.connect(`${W}/journal`, t.gm.token);
    await live.ready();
    live.doc.getMap('m').set('live', 'x'.repeat(3_000_000)); // an incremental update over 2 MB
    expect(await live.rejected()).toBe('update too large');
    expect(await t.s.serverDoc(`${W}/journal`, (d) => d.getMap('m').has('live'))).toBe(false);

    const filler = t.s.connect(`${W}/journal`, t.gm.token);
    await filler.ready();
    for (let i = 0; i < 18; i++) {
      filler.doc.getMap('m').set(`k${i}`, 'x'.repeat(1_900_000));
      filler.provider.flushPendingUpdates(); // one message each, so each is under the 2 MB update limit
    }
    expect(await filler.rejected()).toBe('document too large');
    const size = await t.s.serverDoc(`${W}/journal`, (d) => Y.encodeStateAsUpdate(d).length);
    expect(size).toBeLessThanOrEqual(MAX_DOC_BYTES);
    expect(await t.s.serverDoc(`${W}/journal`, (d) => d.getMap('m').has('k0'))).toBe(true);
  }, 20_000);

  it('keeps a flood of updates from one client from stalling everyone else', async () => {
    const t = await table();
    const entity = t.s.connect(`${W}/entity/${t.corin}`, t.gm.token);
    await entity.ready();
    for (let i = 0; i < 6; i++) {
      entity.doc.getMap('fields').set(`big${i}`, 'x'.repeat(900_000)); // a big document makes each validation costly
      await until(async () => t.s.serverDoc(`${W}/entity/${t.corin}`, (d) => d.getMap('fields').has(`big${i}`)), 5000);
    }
    for (let i = 0; i < 300; i++) entity.doc.getMap('fields').set('n', i);
    let worst = 0;
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      await t.s.api('GET', '/api/server');
      worst = Math.max(worst, performance.now() - start);
    }
    expect(worst).toBeLessThan(150);
  }, 30_000);

  it('refuses an oversized frame without crashing', async () => {
    const t = await table();
    const socket = new WebSocket(t.s.syncUrl);
    await new Promise((r) => socket.addEventListener('open', r));
    const closed = new Promise<number>((r) => socket.addEventListener('close', (e) => r(e.code)));
    socket.send(new Uint8Array(MAX_DOC_BYTES + 128 * 1024));
    expect(await closed).toBe(1009); // message too big
    expect((await t.s.api('GET', '/api/server')).status).toBe(200);
    await t.s.connect(`${W}/index`, t.gm.token).ready();
  });

  it('closes a socket that sends faster than its byte budget, and keeps serving others', async () => {
    const t = await table();
    const mine = t.s.connect(`${W}/journal`, t.player.token); // signed in, so the unauthenticated queue limit isn't what trips
    await mine.ready();
    const socket = (mine.provider.configuration.websocketProvider as unknown as { webSocket: WebSocket }).webSocket;
    const closed = new Promise<{ code: number; reason: string }>((r) => socket.addEventListener('close', (e) => r({ code: e.code, reason: e.reason })));
    // a valid sync step 1 (an empty state vector) padded to 1 MB, so the server accepts each frame as an ordinary message
    const name = new TextEncoder().encode(`${W}/journal`);
    const head = [name.length, ...name, 0 /* Sync */, 0 /* step 1 */, 1, 0 /* a state vector of 1 byte: no clients */];
    const chunk = new Uint8Array(1024 * 1024);
    chunk.set(head);
    // (1 MB frames well under the frame cap; 120 of them are far past the 64 MB burst)
    for (let i = 0; i < 120 && socket.readyState === WebSocket.OPEN; i++) {
      socket.send(chunk);
      if (socket.bufferedAmount > 8 * 1024 * 1024) await new Promise((r) => setTimeout(r, 5));
    }
    expect(await closed).toEqual({ code: 1008, reason: 'Too much data' });
    expect((await t.s.api('GET', '/api/server')).status).toBe(200);
    await t.s.connect(`${W}/index`, t.gm.token).ready();
  });
});

describe('losing access', () => {
  it('disconnects a member whose role is lowered, and they come back with the new rights', async () => {
    const t = await table();
    const journal = t.s.connect(`${W}/journal`, t.player.token);
    await journal.ready();
    journal.doc.getText('t').insert(0, 'Day 1. ');
    await until(async () => (await t.s.serverDoc(`${W}/journal`, (d) => d.getText('t').toString())) === 'Day 1. ');
    await t.s.api('PUT', `/api/worlds/${W}/members/${t.player.id}`, { role: 'viewer' }, t.owner.token);
    await settle(); // the provider reconnects and re-authenticates as a viewer
    journal.doc.getText('t').insert(7, 'Day 2.');
    await settle();
    expect(await t.s.serverDoc(`${W}/journal`, (d) => d.getText('t').toString())).toBe('Day 1. ');
  });

  it('re-checks access once a connection has loaded its document: a role lowered meanwhile applies', async () => {
    let gate: Promise<void> | null = null;
    let release!: () => void;
    const t = await table({ platform: gatedPlatform(() => gate) });
    gate = new Promise((r) => (release = r));
    const gmIndex = t.s.connect(`${W}/gm-index`, t.gm.token); // authenticates, then its load waits at the gate
    await until(() => t.s.sync.hocuspocus.loadingDocuments.has(`${W}/gm-index`));
    await t.s.api('PUT', `/api/worlds/${W}/members/${t.gm.id}`, { role: 'viewer' }, t.owner.token);
    release();
    gate = null;
    await until(() => gmIndex.failed !== undefined); // closed once set up, and as a viewer the reconnect is refused
    await t.s.serverDoc(`${W}/gm-index`, (d) => d.getMap('meta').set('description', 'secret plot'));
    gmIndex.doc.getMap('meta').set('name', 'written by a viewer');
    await settle();
    expect(gmIndex.doc.getMap('meta').get('description')).toBeUndefined();
    expect(await t.s.serverDoc(`${W}/gm-index`, (d) => d.getMap('meta').get('name'))).toBeUndefined();
  });

  it('re-checks access after loading the document, before the connection receives anything', async () => {
    let gate: Promise<void> | null = null;
    let release!: () => void;
    const t = await table({ platform: gatedPlatform(() => gate) });
    gate = new Promise((r) => (release = r));
    const gmIndex = t.s.connect(`${W}/gm-index`, t.gm.token);
    let authenticated = 0;
    gmIndex.provider.on('authenticated', () => authenticated++);
    await until(() => t.s.sync.hocuspocus.loadingDocuments.has(`${W}/gm-index`));
    await t.s.api('PUT', `/api/worlds/${W}/members/${t.gm.id}`, { role: 'viewer' }, t.owner.token);
    release();
    gate = null;
    await gmIndex.denied();
    expect(authenticated).toBe(0); // refused outright: never set up on the document, so nothing was ever sent to it
  });

  it('closes connections whose access token has expired', async () => {
    let clock = Date.now();
    const t = await table({ now: () => clock, revalidateMs: 50 });
    const index = t.s.connect(`${W}/index`, t.player.token);
    await index.ready();
    await settle(150);
    expect(index.failed).toBeUndefined();
    clock += ACCESS_TTL_MS + 1;
    await until(() => index.failed !== undefined);
  });

  it('reads each world\'s index once per re-check sweep, not once per connection', async () => {
    const t = await table();
    const readers = [t.player, t.viewer, t.player, t.viewer].map((who) => t.s.connect(`${W}/entity/${t.aria}`, who.token));
    for (const r of readers) await r.ready();
    t.ownerIndex.provider.destroy();
    await until(() => !t.s.sync.hocuspocus.documents.has(`${W}/index`)); // not loaded: each read opens it
    const opened = vi.spyOn(t.s.sync.hocuspocus, 'openDirectConnection');
    await t.s.sync.revalidate();
    expect(opened.mock.calls.filter(([name]) => name === `${W}/index`)).toHaveLength(1);
    for (const r of readers) expect(r.failed).toBeUndefined();
  });

  it('shares private notes with GMs only while the player allows it', async () => {
    const t = await table();
    const notes = `${W}/notes/${t.player.id}`;
    expect(await t.s.connect(notes, t.gm.token).denied()).toBeTruthy();
    await t.s.api('PUT', `/api/worlds/${W}/me`, { notesShared: true }, t.player.token);
    const reading = t.s.connect(notes, t.gm.token);
    await reading.ready();
    await t.s.api('PUT', `/api/worlds/${W}/me`, { notesShared: false }, t.player.token);
    await until(() => reading.failed !== undefined); // reconnect is refused now
  });

  it('closes every connection of a user who logs out', async () => {
    const t = await table();
    const index = t.s.connect(`${W}/index`, t.player.token);
    await index.ready();
    await t.s.api('POST', '/api/auth/logout', undefined, t.player.token);
    await until(() => index.failed !== undefined);
  });

  it('deletes a world while clients write to it, with nothing written back afterwards', async () => {
    const t = await table();
    const docs = [`${W}/journal`, `${W}/entity/${t.corin}`].map((name) => t.s.connect(name, t.gm.token));
    for (const d of docs) await d.ready();
    let n = 0;
    const writing = setInterval(() => docs[0]!.doc.getMap('m').set(`k${n++}`, n), 5);
    try {
      await settle(100);
      expect((await t.s.api('DELETE', `/api/worlds/${W}`, undefined, t.owner.token)).status).toBe(204);
      expect(await readdir(join(t.s.dir, 'worlds'))).toEqual([]); // deleted by the time the API answers
      expect([...t.s.sync.hocuspocus.documents.keys()]).toEqual([]);
      await settle(500);
      expect(await readdir(join(t.s.dir, 'worlds'))).toEqual([]);
    } finally {
      clearInterval(writing);
    }
    // the id can be put online again, as a fresh world
    await t.s.api('POST', '/api/worlds', { id: W, name: 'Again' }, t.owner.token);
    const index = t.s.connect(`${W}/index`, t.owner.token);
    await index.ready();
    expect(index.doc.getMap('entities').size).toBe(0);
    expect(await readdir(join(t.s.dir, 'worlds'))).toEqual([W]);
  });

  it('drops a deleted world\'s documents from memory even when they won\'t unload', async () => {
    const t = await table();
    const journal = t.s.connect(`${W}/journal`, t.gm.token);
    await journal.ready();
    journal.doc.getMap('m').set('old', 'from the deleted world');
    await until(async () => (await t.s.serverDoc(`${W}/journal`, (d) => d.getMap('m').get('old'))) === 'from the deleted world');
    const stuck = await t.s.sync.hocuspocus.openDirectConnection(`${W}/journal`); // keeps the document in use
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await t.s.api('DELETE', `/api/worlds/${W}`, undefined, t.owner.token);
      expect(logged.mock.calls.some((args) => String(args).includes(`${W}/journal`))).toBe(true);
    } finally {
      logged.mockRestore();
    }
    expect([...t.s.sync.hocuspocus.documents.keys()]).toEqual([]);
    await t.s.api('POST', '/api/worlds', { id: W, name: 'Again' }, t.owner.token);
    const again = t.s.connect(`${W}/journal`, t.owner.token);
    await again.ready();
    expect(again.doc.getMap('m').get('old')).toBeUndefined();
    await stuck.disconnect().catch(() => {});
  }, 15_000);

  it('deletes a world\'s documents and closes its connections when the owner deletes it', async () => {
    const t = await table();
    const index = t.s.connect(`${W}/index`, t.gm.token);
    await index.ready();
    expect(await readdir(join(t.s.dir, 'worlds'))).toEqual([W]);
    await t.s.api('DELETE', `/api/worlds/${W}`, undefined, t.owner.token);
    await until(() => index.failed !== undefined);
    await until(async () => (await readdir(join(t.s.dir, 'worlds'))).length === 0);
  });
});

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
