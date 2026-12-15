import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { ResetConnection } from '@hocuspocus/common';
import { Hocuspocus } from '@hocuspocus/server';
import type { Document, Extension } from '@hocuspocus/server';
import crossws from 'crossws/adapters/node';
import * as Y from 'yjs';
import { checkEntityDoc, checkIndexDoc, syncEntry } from '@worldstack/core';
import type { Db, Platform, Queue } from '@worldstack/storage';
import { lookupAccessToken } from './app.js';
import type { Role } from './app.js';
import { docAccess, parseDocName } from './docs.js';
import type { Access, DocName } from './docs.js';
import { WorldDocs } from './world-docs.js';

/** Bigger single updates are refused (a whole world imported at once should go through the HTTP API, plan 5c). */
export const MAX_UPDATE_BYTES = 2 * 1024 * 1024;

/** What onAuthenticate establishes for a connection to one document. */
export interface SyncContext {
  userId: string;
  role: Role;
  doc: DocName;
  access: Exclude<Access, null>;
}

export interface SyncOptions {
  /** The server database and the queue all its steps run on (shared with the HTTP API). */
  db: Db;
  queue: Queue;
  /** World documents are stored under `<dataDir>/worlds/`. */
  dataDir: string;
  platform: Platform;
  now?: () => number;
}

export interface Sync {
  hocuspocus: Hocuspocus<SyncContext>;
  /** Serves sync on `path` of an existing HTTP server (the HTTP API keeps every other path). */
  attach(server: Server, path?: string): void;
  /** Wire to the HTTP API's hooks: they close connections that lost access, and delete a deleted world's docs. */
  onAccessChange(worldId: string, userId: string | null): void;
  onSessionsRevoked(userId: string): void;
  onNotesShareChange(worldId: string, userId: string): void;
  /** Waits for every stored write of a world (tests, shutdown). */
  flush(worldId: string): Promise<void>;
  close(): Promise<void>;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The sync server (foundation spec §4, features spec §A): authenticates every document connection with an access
 * token, enforces per-role access (secrets never reach players), persists documents per world, and validates every
 * incoming update on a copy before it is applied.
 */
export function createSync(opts: SyncOptions): Sync {
  const docs = new WorldDocs(opts.dataDir, opts.platform);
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

  const ownersOf = (world: string, entityId: string) =>
    withIndex(world, (index) => {
      const owners = index.getMap<Y.Map<unknown>>('entities').get(entityId)?.get('owners');
      return Array.isArray(owners) ? owners.filter((o): o is string => typeof o === 'string') : [];
    });

  const extension: Extension<SyncContext> = {
    async onAuthenticate({ token, documentName, connectionConfig }) {
      const doc = parseDocName(documentName);
      if (!doc) throw new Error('Unknown document');
      const user = await run(() => lookupAccessToken(opts.db, token, now()));
      if (!user) throw new Error('Sign in again');
      const member = await run(() => one<{ role: Role }>('SELECT role FROM members WHERE world_id = ? AND user_id = ?', [doc.world, user.id]));
      if (!member) throw new Error('Not a member of this world');
      const notesShared =
        doc.kind === 'notes' && doc.id !== user.id
          ? (await run(() => one<{ notes_shared: number }>('SELECT notes_shared FROM members WHERE world_id = ? AND user_id = ?', [doc.world, doc.id!])))?.notes_shared === 1
          : false;
      const access = docAccess(member.role, user.id, doc, { notesShared });
      if (!access) throw new Error('Not allowed');
      connectionConfig.readOnly = access === 'read';
      return { userId: user.id, role: member.role, doc, access } satisfies SyncContext;
    },

    async onLoadDocument({ document, documentName }) {
      const doc = parseDocName(documentName);
      if (!doc) throw new Error('Unknown document');
      detach.set(documentName, await docs.load(doc.world, documentName, document));
    },

    async afterUnloadDocument({ documentName }) {
      detach.get(documentName)?.();
      detach.delete(documentName);
    },

    async beforeSync({ type, payload, document, context }) {
      if (type === 0) return; // sync step 1 carries a state vector, not a change
      if (payload.length > MAX_UPDATE_BYTES) throw new Error('Update too large');
      const { doc, access, userId } = context;
      if (access === 'own' && !(await ownersOf(doc.world, doc.id!)).includes(userId)) {
        throw new Error("Only the GM or the character's player can edit this");
      }
      // shortcut: validates the whole document after the update, O(document) per update; fine for world-sized docs
      const after = new Y.Doc();
      try {
        Y.applyUpdate(after, Y.encodeStateAsUpdate(document));
        Y.applyUpdate(after, payload);
        const problems =
          doc.kind === 'index' || doc.kind === 'gm-index'
            ? checkIndexDoc(after)
            : doc.kind === 'entity' || doc.kind === 'entity-gm'
              ? checkEntityDoc(after, doc.id!)
              : []; // journal, notes, known: no structure is defined for them yet (plan 9); size is capped above
        const typeBefore = document.getMap('meta').get('typeId');
        if (access === 'own' && typeBefore !== undefined && after.getMap('meta').get('typeId') !== typeBefore) {
          problems.push("players can't change an entity's type");
        }
        if (problems.length) throw new Error(`Rejected: ${problems.join('; ')}`);
      } finally {
        after.destroy();
      }
    },

    async onChange({ documentName, document }) {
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
    },
  };

  const hocuspocus = new Hocuspocus<SyncContext>({ extensions: [extension], quiet: true });

  /**
   * Closes the whole socket of every matching connection with Hocuspocus's reset code. Closing only the document
   * would leave the provider idle without telling it why; a closed socket makes it reconnect and re-authenticate
   * every document, so lost access shows up as an authentication failure and changed rights apply at once.
   */
  function closeWhere(match: (name: string, ctx: SyncContext) => boolean): void {
    const sockets = new Set<{ close(code?: number, reason?: string): void }>();
    for (const [name, document] of hocuspocus.documents) {
      for (const conn of document.connections.keys()) if (conn.context && match(name, conn.context)) sockets.add(conn.webSocket);
    }
    for (const socket of sockets) socket.close(ResetConnection.code, ResetConnection.reason);
  }

  async function deleteWorld(world: string): Promise<void> {
    closeWhere((name) => name.startsWith(`${world}/`));
    for (const [name, document] of [...hocuspocus.documents]) if (name.startsWith(`${world}/`)) await hocuspocus.unloadDocument(document);
    await docs.deleteWorld(world);
  }

  return {
    hocuspocus,

    attach(server, path = '/sync') {
      const clients = new WeakMap<object, ReturnType<typeof hocuspocus.handleConnection>>();
      const peers = crossws({
        hooks: {
          open(peer) {
            clients.set(peer, hocuspocus.handleConnection(peer.websocket as never, peer.request));
          },
          message(peer, message) {
            clients.get(peer)?.handleMessage(message.uint8Array());
          },
          close(peer, event) {
            clients.get(peer)?.handleClose({ code: event.code ?? 1000, reason: event.reason ?? '' }); // 1000: normal closure
          },
          error(peer, error) {
            console.error('Sync connection error', peer.id, error);
          },
        },
      });
      server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (new URL(req.url ?? '/', 'http://localhost').pathname === path) void peers.handleUpgrade(req, socket, head);
        else socket.destroy();
      });
    },

    onAccessChange(worldId, userId) {
      if (userId === null) void deleteWorld(worldId).catch((e) => console.error(e));
      else closeWhere((name, ctx) => name.startsWith(`${worldId}/`) && ctx.userId === userId);
    },

    onSessionsRevoked(userId) {
      closeWhere((_, ctx) => ctx.userId === userId);
    },

    onNotesShareChange(worldId, userId) {
      closeWhere((name, ctx) => name === `${worldId}/notes/${userId}` && ctx.userId !== userId);
    },

    flush: (worldId) => docs.flush(worldId),

    async close() {
      hocuspocus.closeConnections();
      for (const document of [...hocuspocus.documents.values()]) await hocuspocus.unloadDocument(document);
      await docs.close();
    },
  };
}
