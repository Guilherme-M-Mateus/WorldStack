import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { ResetConnection } from '@hocuspocus/common';
import { Hocuspocus } from '@hocuspocus/server';
import type { Connection, Document, Extension } from '@hocuspocus/server';
import crossws from 'crossws/adapters/node';
import * as Y from 'yjs';
import { checkGmDoc, checkEntityDoc, checkIndexDoc, getType, imageHashes, syncEntry } from '@worldstack/core';
import type { Db, Platform, Queue } from '@worldstack/storage';
import { lookupAccessTokenHash } from './app.js';
import type { Role } from './app.js';
import { tokenHash } from './auth.js';
import { docAccess, parseDocName } from './docs.js';
import type { Access, DocName } from './docs.js';
import { WorldDocs } from './world-docs.js';

/**
 * Bigger incremental updates are refused (a whole world imported at once should go through the HTTP API, plan 5c).
 * The initial sync (sync step 2, carrying a client's offline edits) may be as big as a whole document.
 */
export const MAX_UPDATE_BYTES = 2 * 1024 * 1024;
/** No document grows past this (its encoded state); websocket frames are capped just above it. */
export const MAX_DOC_BYTES = 32 * 1024 * 1024;
/** Per socket, what a client may send: refilled at 8 MB/s up to a 64 MB burst; past it the socket is closed (1008). */
const INBOUND_BYTES_PER_SECOND = 8 * 1024 * 1024;
const INBOUND_BURST_BYTES = 64 * 1024 * 1024;

/** What onAuthenticate establishes for a connection to one document. */
export interface SyncContext {
  userId: string;
  role: Role;
  doc: DocName;
  access: Exclude<Access, null>;
  /** Hash of the access token the connection signed in with (not the token): re-checked while it stays open. */
  tokenHash: string;
}

export interface SyncOptions {
  /** The server database and the queue all its steps run on (shared with the HTTP API). */
  db: Db;
  queue: Queue;
  /** World documents are stored under `<dataDir>/worlds/`. */
  dataDir: string;
  platform: Platform;
  now?: () => number;
  /** How often every open connection is re-checked (token expiry, any missed revocation). Default 60 s. */
  revalidateMs?: number;
}

export interface Sync {
  extraDocs(world: string, user: string, role: Role): Promise<string[]>;
  publicImage(world: string, entity: string, hash: string): Promise<boolean>;
  hocuspocus: Hocuspocus<SyncContext>;
  /** Serves sync on `path` of an existing HTTP server (the HTTP API keeps every other path). */
  attach(server: Server, path?: string): void;
  /** Wire to the HTTP API's hooks: they close connections that lost access, and delete a deleted world's docs (awaitable). */
  onAccessChange(worldId: string, userId: string | null): void | Promise<void>;
  onSessionsRevoked(userId: string): void;
  onNotesShareChange(worldId: string, userId: string): void;
  /** Re-checks every open connection now, closing those that lost access (also runs every `revalidateMs`). */
  revalidate(): Promise<void>;
  /** Waits for every stored write of a world (tests, shutdown). */
  flush(worldId: string): Promise<void>;
  close(): Promise<void>;
}

/** Validated updates per second each connection may cost, and how many it may send at once before waiting. */
const VALIDATIONS_PER_SECOND = 30;
const VALIDATION_BURST = 100;

/** A client's presence state (awareness: cursor, selection, …) may be at most this big as JSON. */
const MAX_PRESENCE_BYTES = 16 * 1024;

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The sync server (foundation spec §4, features spec §A): authenticates every document connection with an access
 * token, enforces per-role access (secrets never reach players), persists documents per world, and validates every
 * incoming update on a copy before it is applied.
 */
export function createSync(opts: SyncOptions): Sync {
  const docs = new WorldDocs(opts.dataDir, opts.platform, undefined, async (world) =>
    Boolean(await run(() => one('SELECT id FROM worlds WHERE id = ?', [world]))),
  );
  const detach = new Map<string, () => void>();
  const run = <T>(fn: () => Promise<T>) => opts.queue.run(fn);
  const now = opts.now ?? Date.now;
  const one = async <T>(sql: string, params: string[]) => (await opts.db.all<T>(sql, params))[0];

  /** Reads the world index through Hocuspocus, so a loaded index is reused and changes broadcast to clients. */
  async function withIndex<T>(world: string, fn: (index: Document) => T): Promise<T> {
    const conn = await hocuspocus.openDirectConnection(`${world}/index`);
    try {
      let out!: T;
      await conn.transact((index) => {
        out = fn(index);
      });
      return out;
    } finally {
      await conn.disconnect();
    }
  }

  /** Reads the world index: the loaded document when there is one (no transaction needed to read), else through withIndex. */
  async function readIndex<T>(world: string, fn: (index: Y.Doc) => T): Promise<T> {
    const loaded = hocuspocus.documents.get(`${world}/index`);
    return loaded ? fn(loaded) : withIndex(world, fn);
  }

  /** An entity's entry in the public index, if it has one (entities only in the GM index are secret). */
  const entryOf = (world: string, entityId: string) =>
    readIndex(world, (index) => {
      const entry = index.getMap<unknown>('entities').get(entityId);
      if (!(entry instanceof Y.Map)) return undefined;
      const owners: unknown = entry.get('owners');
      const typeId = entry.get('typeId');
      const type = typeof typeId === 'string' ? getType(index, typeId) : undefined;
      return { type, owners: Array.isArray(owners) ? owners.filter((o): o is string => typeof o === 'string') : [], typeId };
    });
  const seesPublicOnly = (role: Role) => role === 'player' || role === 'viewer';

  /** Ids of the entities in a world's public index; `cache` shares one read of each index across a sweep. */
  function publicIds(world: string, cache: Map<string, Promise<Set<string>>>): Promise<Set<string>> {
    let ids = cache.get(world);
    if (!ids) {
      ids = readIndex(world, (index) => new Set([...index.getMap<unknown>('entities')].filter(([, e]) => e instanceof Y.Map).map(([id]) => id)));
      cache.set(world, ids);
    }
    return ids;
  }

  /**
   * What the holder of the access token with this hash may do with `doc` right now; null if nothing. A sweep passes
   * `indexes` so each world's index is read once for all its connections.
   */
  async function authorize(hash: string, doc: DocName, indexes?: Map<string, Promise<Set<string>>>): Promise<SyncContext | null> {
    const user = await run(() => lookupAccessTokenHash(opts.db, hash, now()));
    if (!user) return null;
    const member = await run(() => one<{ role: Role }>('SELECT role FROM members WHERE world_id = ? AND user_id = ?', [doc.world, user.id]));
    if (!member) return null;
    const notesShared =
      doc.kind === 'notes' && doc.id !== user.id
        ? (await run(() => one<{ notes_shared: number }>('SELECT notes_shared FROM members WHERE world_id = ? AND user_id = ?', [doc.world, doc.id!])))?.notes_shared === 1
        : false;
    const access = docAccess(member.role, user.id, doc, { notesShared });
    if (access && doc.kind === 'entity' && seesPublicOnly(member.role)) {
      const listed = indexes ? (await publicIds(doc.world, indexes)).has(doc.id!) : Boolean(await entryOf(doc.world, doc.id!));
      if (!listed) return null;
    }
    return access && { userId: user.id, role: member.role, doc, access, tokenHash: hash };
  }

  /** Whether an open connection still has the access it was opened with (a failed check counts as no). */
  const stillAllowed = async (ctx: SyncContext, indexes?: Map<string, Promise<Set<string>>>) =>
    (await authorize(ctx.tokenHash, ctx.doc, indexes).catch(() => null))?.access === ctx.access;

  /**
   * A connection's first re-check, once it is set up. Rights can change after onAuthenticate while the document is
   * still loading, and closeWhere can't see the connection then; its sync messages wait for this.
   */
  const firstCheck = new WeakMap<Connection<SyncContext>, Promise<boolean>>();
  function checkedOnce(conn: Connection<SyncContext>): Promise<boolean> {
    let check = firstCheck.get(conn);
    if (!check) {
      check = stillAllowed(conn.context).then((ok) => {
        if (!ok) drop([conn]);
        return ok;
      });
      firstCheck.set(conn, check);
    }
    return check;
  }

  /** Re-checks every open connection, closing those that lost access (expired tokens, missed revocations). */
  let sweeping = false;
  async function revalidateAll(): Promise<void> {
    if (sweeping) return;
    sweeping = true;
    try {
      const failed: Connection<SyncContext>[] = [];
      const indexes = new Map<string, Promise<Set<string>>>();
      for (const document of [...hocuspocus.documents.values()]) {
        for (const conn of document.connections.keys() as Iterable<Connection<SyncContext>>) {
          if (conn.context && !(await stillAllowed(conn.context, indexes))) failed.push(conn);
        }
      }
      drop(failed);
    } finally {
      sweeping = false;
    }
  }
  let closing = false;
  const closeSockets: (() => void)[] = [];
  const sweep = setInterval(() => void revalidateAll().catch((e) => console.error(e)), opts.revalidateMs ?? 60_000);
  sweep.unref();

  /**
   * Whether `update` could take `document` past MAX_DOC_BYTES. Keeps an upper bound of its size (last encoded size plus
   * the updates accepted since) and only re-encodes the document when the bound nears the cap.
   * shortcut: server-side writes (index mirroring) aren't counted, and near the cap every update re-encodes; fine at this cap.
   */
  const sizes = new WeakMap<Document, number>();
  function wouldOverflow(document: Document, update: Uint8Array): boolean {
    let size = sizes.get(document);
    if (size === undefined || size + update.length > MAX_DOC_BYTES) size = Y.encodeStateAsUpdate(document).length;
    if (size + update.length > MAX_DOC_BYTES) return true;
    sizes.set(document, size + update.length);
    return false;
  }

  /**
   * Waits until this connection may cost another validation (token bucket). Messages are handled in order per
   * connection, so waiting here slows only that client. Always yields to the event loop first, so other clients and
   * HTTP requests get a turn between validations even within a burst.
   */
  const buckets = new WeakMap<Connection<SyncContext>, { tokens: number; at: number }>();
  async function throttle(conn: Connection<SyncContext>): Promise<void> {
    const t = Date.now();
    const bucket = buckets.get(conn) ?? { tokens: VALIDATION_BURST, at: t };
    bucket.tokens = Math.min(VALIDATION_BURST, bucket.tokens + ((t - bucket.at) * VALIDATIONS_PER_SECOND) / 1000) - 1;
    bucket.at = t;
    buckets.set(conn, bucket);
    const wait = bucket.tokens < 0 ? (-bucket.tokens * 1000) / VALIDATIONS_PER_SECOND : 0;
    await new Promise((r) => (wait ? setTimeout(r, wait) : setImmediate(r)));
  }

  /**
   * Drops the update being handled, tells the client why (stateless `{"type":"rejected","reason"}`) and closes that
   * document connection: the client's later updates build on the dropped one and could never apply. Logged at most
   * once a minute per user, so a hostile client can't flood the logs by reconnecting.
   */
  const lastLogged = new Map<string, number>();
  function reject(conn: Connection<SyncContext>, reason: string): void {
    conn.readOnly = true;
    reason = reason.length > 500 ? `${reason.slice(0, 499)}…` : reason; // problems can be many and each carries client-chosen names
    conn.sendStateless(JSON.stringify({ type: 'rejected', reason }));
    conn.close({ code: 1000, reason: 'Update rejected' }); // the document only; the socket and its other documents stay
    const t = Date.now();
    if (t - (lastLogged.get(conn.context.userId) ?? -Infinity) < 60_000) return;
    lastLogged.set(conn.context.userId, t);
    for (const [user, at] of lastLogged) if (t - at >= 60_000) lastLogged.delete(user); // keeps the map small
    console.warn(`Rejected an update to ${conn.document.name} from user ${conn.context.userId}: ${reason}`);
  }

  const extension: Extension<SyncContext> = {
    async onAuthenticate({ token, documentName, connectionConfig, request, socketId }) {
      const doc = parseDocName(documentName);
      const hash = tokenHash(token);
      const first = doc && (await authorize(hash, doc));
      if (!first) throw new Error('Not allowed'); // the provider only learns "permission denied" either way
      // Load the document now and check again: rights can change while it loads, and a connection that is set up
      // receives broadcasts and presence at once. After this check only microtasks run until it is set up (unless the
      // document is unloaded meanwhile and loads again; the first check in connected covers that).
      const document = await hocuspocus.createDocument(documentName, request, socketId, connectionConfig, first);
      const ctx = await authorize(hash, first.doc);
      if (ctx?.access !== first.access) {
        void hocuspocus.unloadDocument(document).catch((e) => console.error(e)); // only if nobody else uses it
        throw new Error('Not allowed');
      }
      connectionConfig.readOnly = ctx.access === 'read';
      return ctx;
    },

    async connected({ connection }) {
      if (closing) return drop([connection]); // set up while the server was closing (its document was loading)
      await checkedOnce(connection);
    },

    async onLoadDocument({ document, documentName }) {
      if (closing) throw new Error('Server shutting down');
      const doc = parseDocName(documentName);
      if (!doc) throw new Error('Unknown document');
      detach.set(documentName, await docs.load(doc.world, documentName, document));
      if (doc.kind === 'index') {
        // an entity leaving the public index (deleted, or made secret) closes what players and viewers had open of it
        document.getMap('entities').observe((event) => {
          for (const [id, change] of event.changes.keys) {
            if (change.action === 'delete') closeWhere((name, ctx) => name === `${doc.world}/entity/${id}` && seesPublicOnly(ctx.role));
          }
        });
      }
    },

    async afterUnloadDocument({ documentName }) {
      detach.get(documentName)?.();
      detach.delete(documentName);
    },

    async beforeSync({ type, payload, document, context, connection }) {
      // Hocuspocus keeps handling what was queued on a connection after it closed; throwing ends that (and clears the
      // queue). Checked again after every await.
      const stillOpen = () => {
        if (!document.hasConnection(connection)) throw new Error('Connection closed');
      };
      stillOpen();
      if (!(await checkedOnce(connection))) throw new Error('Access changed'); // already closed; nothing may be sent back
      stillOpen();
      if (type === 0) return; // sync step 1 carries a state vector, not a change
      const { doc, access, userId } = context;
      // Unwanted updates are dropped through readOnly (set for each update) and reject(), not thrown: Hocuspocus would
      // log every throw.
      connection.readOnly = access === 'read';
      if (connection.readOnly) return; // spend nothing on it
      if (payload.length > (type === 1 ? MAX_DOC_BYTES : MAX_UPDATE_BYTES)) return reject(connection, 'update too large');
      const check =
        doc.kind === 'index' || doc.kind === 'gm-index'
          ? checkIndexDoc
          : doc.kind === 'entity-gm' ? checkGmDoc : doc.kind === 'entity'
            ? (d: Y.Doc) => checkEntityDoc(d, doc.id!)
            : undefined; // journal, notes, known: unchecked beyond the size cap (shortcut: a player could write odd roots or nodes into the journal; the editor schema drops them on render, add checkRoots({body:'xml'}) if rendering ever stops going through TipTap)
      await throttle(connection); // before reading ownership, so the wait can't make that stale
      stillOpen();
      const entry = access === 'own' ? await entryOf(doc.world, doc.id!) : undefined;
      stillOpen();
      if (access === 'own') {
        // non-owners read along: Hocuspocus drops (or acks) what a read-only connection sends
        connection.readOnly = !entry?.owners.includes(userId);
        if (connection.readOnly) return;
      }
      if (wouldOverflow(document, payload)) return reject(connection, 'document too large');
      // every kind gets a validation copy, structural checks or not
      // shortcut: validates the whole document after the update, O(document) per update; fine for world-sized docs
      const after = new Y.Doc();
      let problems: string[];
      try {
        Y.applyUpdate(after, Y.encodeStateAsUpdate(document));
        Y.applyUpdate(after, payload);
        // Structs or deletions that can't apply yet (a gap in some client's clock) would apply later, inside whoever's
        // update fills the gap, with that sender's rights and no check of their own: refuse them now.
        problems = after.store.pendingStructs || after.store.pendingDs ? ['update depends on changes the server does not have'] : (check?.(after) ?? []);
        // Only a GM may publish a new image. A player must not grant access by supplying a hash.
        if (access === 'own' && !problems.length) {
          const before = imageHashes(document, entry?.type);
          if ([...imageHashes(after, entry?.type)].some(hash => !before.has(hash)))
            problems.push('Only a GM can publish an image');
        }
        // the GM sets the type (in the index entry, even before the entity doc reaches the server)
        const typeAfter = after.getMap('meta').get('typeId');
        if (access === 'own' && typeAfter !== document.getMap('meta').get('typeId') && typeAfter !== entry?.typeId) {
          problems.push("players can't change an entity's type");
        }
      } catch {
        problems = ['malformed update'];
      } finally {
        after.destroy();
      }
      if (problems.length) reject(connection, problems.join('; '));
    },

    /** Presence names the user the server signed in (clients can't pose as someone else) and stays small. */
    async beforeHandleAwareness({ states, context }) {
      if (!context) return; // the server's own
      for (const [clientId, state] of states) {
        if (JSON.stringify(state).length > MAX_PRESENCE_BYTES) states.delete(clientId);
        else state.user = { id: context.userId };
      }
    },

    // Hocuspocus doesn't await onChange: a rejection here would be unhandled and end the process.
    async onChange({ documentName, document }) {
      try {
        const doc = parseDocName(documentName);
        if (doc?.kind !== 'entity') return;
        // Players can't write the index, so the server mirrors an entity's name, type and existence into it.
        const meta = document.getMap<unknown>('meta').toJSON();
        if (typeof meta.id !== 'string') return; // not written yet
        const loaded = hocuspocus.documents.get(`${doc.world}/index`);
        const entry = loaded?.getMap<Y.Map<unknown>>('entities').get(doc.id!);
        if (entry && entry.get('name') === meta.name && entry.get('typeId') === meta.typeId && sameJson(entry.get('exists'), meta.exists)) return;
        await withIndex(doc.world, (index) => {
          if (index.getMap('entities').has(doc.id!)) syncEntry(index, document);
        });
      } catch (e) {
        console.error('Could not mirror an entity into the index', documentName, e);
      }
    },
  };

  const hocuspocus = new Hocuspocus<SyncContext>({ extensions: [extension], quiet: true });

  /**
   * Closes the whole socket of every matching connection with Hocuspocus's reset code. Closing only the document
   * would leave the provider idle without telling it why; a closed socket makes it reconnect and re-authenticate
   * every document, so lost access shows up as an authentication failure and changed rights apply at once.
   */
  function closeWhere(match: (name: string, ctx: SyncContext) => boolean): void {
    const conns: Connection<SyncContext>[] = [];
    for (const [name, document] of hocuspocus.documents) {
      for (const conn of document.connections.keys() as Iterable<Connection<SyncContext>>) if (conn.context && match(name, conn.context)) conns.push(conn);
    }
    drop(conns);
  }

  /** Closes these connections at once (they stop counting for their document) and their sockets (see closeWhere). */
  function drop(conns: Iterable<Connection<SyncContext>>): void {
    const sockets = new Set<{ close(code?: number, reason?: string): void }>();
    for (const conn of conns) {
      conn.close(ResetConnection);
      sockets.add(conn.webSocket);
    }
    for (const socket of sockets) socket.close(ResetConnection.code, ResetConnection.reason);
  }

  /**
   * Unloads the matching documents, including ones still loading; callers close their connections first. Hocuspocus
   * keeps a document while its debounced store is pending or running (a no-op here: DocStore persists every update),
   * so stores are run now and the unload retried until the documents are gone; after 5 s they are dropped anyway.
   */
  async function unloadWhere(match: (name: string) => boolean): Promise<void> {
    const giveUp = Date.now() + 5000;
    for (;;) {
      const loading = [...hocuspocus.loadingDocuments].filter(([name]) => match(name)).map(([, load]) => load);
      const loaded = [...hocuspocus.documents.values()].filter((document) => match(document.name));
      if (!loading.length && !loaded.length) return;
      if (Date.now() > giveUp) {
        // still in use (e.g. a stuck direct connection): drop them anyway, so a world id put online again is never
        // served these from memory
        console.error('Documents still in use after 5 s, dropped from memory:', loaded.map((d) => d.name));
        for (const document of loaded) {
          hocuspocus.closeConnections(document.name);
          hocuspocus.documents.delete(document.name);
          detach.get(document.name)?.();
          detach.delete(document.name);
          document.destroy();
        }
        return;
      }
      await Promise.allSettled(loading);
      hocuspocus.flushPendingStores();
      for (const document of loaded) await hocuspocus.unloadDocument(document);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  async function deleteWorld(world: string): Promise<void> {
    closeWhere((name) => name.startsWith(`${world}/`));
    await unloadWhere((name) => name.startsWith(`${world}/`));
    await docs.deleteWorld(world);
  }

  return {
    hocuspocus,

    attach(server, path = '/sync') {
      const clients = new WeakMap<object, ReturnType<typeof hocuspocus.handleConnection>>();
      const budgets = new WeakMap<object, { bytes: number; at: number }>();
      const peers = crossws({
        serverOptions: { maxPayload: MAX_DOC_BYTES + 64 * 1024 }, // bigger frames are refused before they are buffered
        hooks: {
          open(peer) {
            clients.set(peer, hocuspocus.handleConnection(peer.websocket as never, peer.request));
          },
          message(peer, message) {
            const data = message.uint8Array();
            // token bucket per socket: Hocuspocus queues what it hasn't processed yet, so unbounded input is unbounded memory
            const t = Date.now();
            const bucket = budgets.get(peer) ?? { bytes: INBOUND_BURST_BYTES, at: t };
            bucket.bytes = Math.min(INBOUND_BURST_BYTES, bucket.bytes + ((t - bucket.at) / 1000) * INBOUND_BYTES_PER_SECOND) - data.length;
            bucket.at = t;
            budgets.set(peer, bucket);
            if (bucket.bytes < 0) return peer.close(1008, 'Too much data');
            clients.get(peer)?.handleMessage(data);
          },
          close(peer, event) {
            clients.get(peer)?.handleClose({ code: event.code ?? 1000, reason: event.reason ?? '' }); // 1000: normal closure
          },
          error(peer, error) {
            console.error('Sync connection error', peer.id, error);
          },
        },
      });
      closeSockets.push(() => peers.closeAll(1001, 'Server shutting down')); // 1001: going away
      server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (!closing && new URL(req.url ?? '/', 'http://localhost').pathname === path) void peers.handleUpgrade(req, socket, head);
        else socket.destroy();
      });
    },

    async extraDocs(world, user, role) {
      const result: string[] = [];
      const shared = await run(() => opts.db.all<{ user_id: string }>(
        'SELECT user_id FROM members WHERE world_id=? AND notes_shared=1', [world]));
      for (const { doc: name } of await docs.names(world)) {
        const doc = parseDocName(name);
        if (!doc || doc.world !== world || doc.kind === 'index' || doc.kind === 'entity') continue;
        if (docAccess(role, user, doc, { notesShared: shared.some(u => u.user_id === doc.id) }))
          result.push(name.slice(world.length + 1));
      }
      return result;
    },

    async publicImage(world, entity, hash) {
      if (!await entryOf(world, entity)) return false;
      const conn = await hocuspocus.openDirectConnection(world + '/entity/' + entity);
      try {
        return await readIndex(world, index => {
          const type = index.getMap<Y.Map<string>>('entities').get(entity)?.get('typeId');
          return !!type && imageHashes(conn.document!, getType(index, type)).has(hash);
        });
      } finally { await conn.disconnect(); }
    },

    onAccessChange(worldId, userId) {
      if (userId === null) return deleteWorld(worldId).catch((e) => console.error(e));
      closeWhere((name, ctx) => name.startsWith(`${worldId}/`) && ctx.userId === userId);
    },

    onSessionsRevoked(userId) {
      closeWhere((_, ctx) => ctx.userId === userId);
    },

    onNotesShareChange(worldId, userId) {
      closeWhere((name, ctx) => name === `${worldId}/notes/${userId}` && ctx.userId !== userId);
    },

    revalidate: revalidateAll,
    flush: (worldId) => docs.flush(worldId),

    async close() {
      closing = true;
      clearInterval(sweep);
      for (const closeAll of closeSockets) closeAll();
      hocuspocus.closeConnections(); // at once: socket close events arrive later, and documents with connections don't unload
      await unloadWhere(() => true);
      await docs.close();
    },
  };
}
