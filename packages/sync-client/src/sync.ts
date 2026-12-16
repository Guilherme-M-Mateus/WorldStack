import * as Y from 'yjs';
import { getType, worldAccess, forkWorld, getWorldMeta, getEntry, imageHashes, listEntries, checkIndexDoc } from '@worldstack/core';
import { WorldStore, type Platform } from '@worldstack/storage';
import type { Session } from './index.js';
import { Channel, Denied, Rejected } from './transport.js';
import { syncAssets } from './assets.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export interface Member {userId:string; username:string; role:Role; notesShared:boolean}
type Role = 'owner' | 'gm' | 'player' | 'viewer';
type State = 'connecting' | 'online' | 'offline' | 'revoked' | 'rejected' | 'sign-in-required' | 'stopped';
const local = Symbol('persisted');
const binding = (session: Session, id: string) => JSON.stringify([session.origin, session.userId, id]);

const attached = new WeakSet<WorldStore>();

/** One live attachment per open folder. Poll state/error for UI, call stop before detaching. */
export class WorldSync {
  #channels = new Map<string, Channel>();
  #modes = new Map<string, boolean>();
  #abort = new AbortController();
  #running: Promise<void> | undefined;
  #timer?: ReturnType<typeof setTimeout>;
  #unsubscribe: () => void;
  #dirty = false;
  #incoming = Promise.resolve();
  #delay = 1000;
  readonly id: string;
  state: State = 'connecting';
  role?: Role;
  error: unknown;
  missingAssets: string[] = [];

  private constructor(private session: Session, readonly store: WorldStore) {
    this.id = getWorldMeta(store.index).id;
    if (!uuid.test(this.id)) throw Error('Invalid world id');
    this.#unsubscribe = store.onReplicaChange((name, update) => {
      if (name === 'index' && store.index.getMap('meta').get('id') !== this.id) {
        this.#fail(new Rejected('World identity changed'));
        return;
      }
      const channel = this.#channels.get(name);
      if (channel && update && this.canWrite(name)) {
        try { Y.applyUpdate(channel.doc, update, local); }
        catch (error) { this.#fail(error); }
      }
      if (!channel || !update || name === 'index' || name === 'gm-index') this.#schedule(100);
    });
    session.signal.addEventListener('abort', this.stop, { once: true });
    store.closing.addEventListener('abort', this.stop, { once: true });
  }

  static async attach(session: Session, store: WorldStore) {
    session.signal.throwIfAborted();
    const id = getWorldMeta(store.index).id;
    const saved = await store.syncBinding();
    session.signal.throwIfAborted();
    if (store.closing.aborted || worldAccess(store.index) !== 'readwrite') throw Error('Cannot sync this world');
    if (!session.userId || (saved !== binding(session, id) && saved !== 'pending:' + binding(session, id))) throw Error('Wrong server, account, world or stopped sync');
    if (attached.has(store)) throw Error('World is already attached');
    const sync = new WorldSync(session, store);
    attached.add(store);
    sync.#schedule(0);
    return sync;
  }

  /** Number of active documents still awaiting synchronization. */
  get pending() {
    return this.store.pendingWrites + [...this.#channels].filter(([name, channel]) => channel.pending(this.canWrite(name))).length;
  }

  get userId() { return this.session.userId!; }
  async members():Promise<Member[]> {
    const r = await this.session.request('/api/worlds/'+this.id+'/members');
    if (!r.ok) throw Error('Cannot load members');
    return await r.json() as Member[];
  }

  async shareNotes(notesShared: boolean): Promise<void> {
    if (!this.canWrite('notes/' + this.userId)) throw Error('Notes unavailable');
    const r = await this.session.request('/api/worlds/' + this.id + '/me', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notesShared }),
    });
    if (!r.ok || (await r.json()).notesShared !== notesShared) throw Error('Sharing setting was not saved');
  }

  canWrite(name: string) {
    if (this.#abort.signal.aborted || !this.role) return false;
    const [kind, id] = name.split('/');
    if (kind === 'notes') return id === this.session.userId && this.role !== 'viewer';
    if (this.role === 'owner' || this.role === 'gm') return true;
    return this.role === 'player' && !name.endsWith('/gm') && (kind === 'journal' ||
      (kind === 'entity' && !!id && !!getEntry(this.store.index, id)?.owners.includes(this.session.userId!)));
  }

  #schedule(ms: number) {
    if (this.#abort.signal.aborted) return;
    if (this.#running) { this.#dirty = true; return; }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.syncNow().catch(() => {}), ms);
  }

  #fail(error: unknown) {
    if (this.#abort.signal.aborted) return;
    this.error = error;
    if (error instanceof Rejected) {
      this.state = 'rejected';
      void this.store.setSyncBinding('rejected:' + binding(this.session, this.id)).catch(e => { this.error = e; });
      this.stop();
    } else if (this.session.status === 'sign-in-required') {
      this.state = 'sign-in-required';
      this.stop();
    } else {
      this.state = 'offline';
      this.#schedule(this.#delay);
      this.#delay = Math.min(this.#delay * 2, 30000);
    }
  }

  syncNow(): Promise<void> {
    if (this.#abort.signal.aborted) return Promise.reject(this.error ?? Error('Sync stopped'));
    if (this.#running) return this.#running;
    clearTimeout(this.#timer);
    this.#dirty = false;
    this.#running = this.#scan().catch(e => { this.#fail(e); throw this.error ?? e; }).finally(() => {
      this.#running = undefined;
      this.#schedule(this.state === 'offline' ? this.#delay : this.#dirty ? 100 : 30000);
    });
    return this.#running;
  }

  async #document(name: string) {
    const { store, session } = this;
    let channel = this.#channels.get(name);
    const writable = this.canWrite(name);
    // The server fixes read/write access when a connection opens, so reopen when ours changed.
    if (channel && this.#modes.get(name) !== writable) { channel.close(); this.#channels.delete(name); channel = undefined; }
    if (!channel) {
      this.#modes.set(name, writable);
      const doc = new Y.Doc();
      await store.loadReplica(name, doc);
      this.#abort.signal.throwIfAborted();
      channel = new Channel(session, this.id + '/' + name, error => {
        this.#channels.delete(name);
        this.#fail(error);
      }, doc, () => {
        if (this.#abort.signal.aborted) return;
        this.state = 'offline';
        this.#schedule(200);
      });
      this.#channels.set(name, channel);
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin === local) return;
        this.#incoming = this.#incoming.then(async () => {
          if (!this.#abort.signal.aborted) await store.receiveReplica(name, update);
        }).catch(error => {
          this.#fail(error);
          this.stop();
        });
      });
      channel.attach();
    }
    await channel.ready(writable);
    await this.#incoming;
    this.#abort.signal.throwIfAborted();
    return channel;
  }

  async #scan() {
    const { store, session, id } = this;
    if (getWorldMeta(store.index).id !== id) throw new Rejected('World identity changed');
    const response = await session.request('/api/worlds/' + id + '/sync');
    this.#abort.signal.throwIfAborted();
    if (response.status === 404) {
      this.state = 'revoked';
      this.stop();
      await store.setRevoked(true);
      throw new Denied(id);
    }
    if (!response.ok) throw Error('World access unavailable');
    const { role, extra } = await response.json() as { role: Role; extra: string[] };
    this.#abort.signal.throwIfAborted();
    if (!['owner', 'gm', 'player', 'viewer'].includes(role)) throw Error('Invalid role');
    if (this.role && role !== this.role) this.#detach();
    this.role = role;
    await store.setRevoked(false);
    const manager = role === 'gm' || role === 'owner';
    await this.#document('index');
    if (getWorldMeta(store.index).id !== id) throw new Rejected('World identity changed');
    const names = new Set(listEntries(store.index).map(entry => 'entity/' + entry.id));
    const ancillary = new Set(extra);
    for (const { doc } of await store.replicaNames()) {
      if (doc === 'journal' || (role !== 'viewer' && doc === 'notes/' + session.userId) ||
        (manager && (doc === 'gm-index' || doc.startsWith('known/') || doc.endsWith('/gm')))) ancillary.add(doc);
    }
    if (manager) {
      const gm = await this.#document('gm-index');
      for (const entry of listEntries(gm.doc)) names.add('entity/' + entry.id);
      names.add('gm-index');
    }
    for (const name of ancillary) if (name !== 'gm-index') names.add(name);
    for (const [name, channel] of this.#channels) {
      if (name !== 'index' && !names.has(name)) { channel.close(); this.#channels.delete(name); }
    }
    const references = new Map<string, string>();
    for (const name of names) {
      if (name === 'gm-index') continue;
      this.#abort.signal.throwIfAborted();
      const [kind, key, suffix] = name.split('/');
      if (name !== 'journal' && (!key || !uuid.test(key) || !['known', 'notes', 'entity'].includes(kind!) ||
        (name !== kind + '/' + key && name !== 'entity/' + key + '/gm'))) throw Error('Invalid document name');
      const channel = await this.#document(name);
      const entry = kind === 'entity' && !suffix && key ? getEntry(store.index, key) : undefined;
      if (kind === 'entity' && !suffix && !channel.doc.getMap('meta').has('id')) throw Error('Entity not uploaded yet');
      if (entry) {
        for (const hash of imageHashes(channel.doc, getType(store.index, entry.typeId))) references.set(hash, entry.id);
      }
      if (!store.isOpenDocument(name)) { channel.close(); this.#channels.delete(name); }
    }
    await store.flush();
    this.missingAssets = await syncAssets(session, store, id, manager, references, this.#abort.signal);
    this.#abort.signal.throwIfAborted();
    const saved = await store.syncBinding();
    this.#abort.signal.throwIfAborted();
    if (saved === 'pending:' + binding(session, id) && !this.missingAssets.length)
      await store.setSyncBinding(binding(session, id));
    this.#abort.signal.throwIfAborted();
    this.error = undefined;
    this.state = 'online';
    this.#delay = 1000;
  }

  #detach() {
    for (const channel of this.#channels.values()) channel.close();
    this.#channels.clear();
  }

  stop = () => {
    if (this.#abort.signal.aborted) return;
    this.#abort.abort();
    attached.delete(this.store);
    this.#unsubscribe();
    this.store.closing.removeEventListener('abort', this.stop);
    this.session.signal.removeEventListener('abort', this.stop);
    clearTimeout(this.#timer);
    this.#detach();
    if (this.state === 'online' || this.state === 'connecting' || this.state === 'offline') this.state = 'stopped';
  };
}

async function firstSync(session: Session, store: WorldStore, id: string) {
  // A retry can resume without creating another remote world.
  await store.setSyncBinding('pending:' + binding(session, id));
  const sync = await WorldSync.attach(session, store);
  try { await sync.syncNow(); return sync; }
  catch (error) { sync.stop(); throw error; }
}

export async function putOnline(session: Session, store: WorldStore) {
  if (await store.syncBinding() || store.access !== 'readwrite') throw Error('Expected writable local world');
  for (let attempt = 0; attempt < 3; attempt++) {
    await store.flush();
    const { id, name } = getWorldMeta(store.index);
    if (!uuid.test(id)) throw Error('Invalid world id');
    const response = await session.request('/api/worlds', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, name }),
    });
    if (response.status === 201) return firstSync(session, store, id);
    if (response.status !== 409 || (await response.json()).code !== 'world_id_taken') throw Error('World creation failed');
    if (attempt < 2) forkWorld(store.index, name);
  }
  throw Error('World id collision');
}

export async function download(session: Session, id: string, dir: string, platform: Platform) {
  if (!uuid.test(id)) throw Error('Invalid world id');
  const index = new Channel(session, id + '/index', () => {});
  try {
    index.attach();
    await index.ready();
    if (checkIndexDoc(index.doc).length || getWorldMeta(index.doc).id !== id) throw Error('Invalid remote index');
    const store = await WorldStore.fromIndex(dir, index.doc, platform);
    index.close();
    try {
      return await firstSync(session, store, id);
    } catch (error) { await store.close(); throw error; }
  } finally { index.close(); }
}

export async function makeLocalCopy(session: Session, id: string, dir: string, platform: Platform) {
  const sync = await download(session, id, dir, platform);
  sync.stop();
  const { store } = sync;
  try {
    if (sync.missingAssets.length) throw Error('Incomplete asset download');
    // Keep an interrupted fork bound to the old id so it cannot sync under the new id.
    forkWorld(store.index, getWorldMeta(store.index).name + ' (copy)');
    await store.flush();
    await store.setSyncBinding(null);
    return store;
  } catch (error) { await store.close(); throw error; }
}
