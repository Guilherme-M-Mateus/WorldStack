import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { nodePlatform } from '@worldstack/storage/node';
import type { Db, Platform } from '@worldstack/storage';
import { createWorldStackServer, migrateServer } from '../src/index.js';

export const PASSWORD = 'correct horse battery';

/** Polls until `check` passes or `ms` elapse. */
export async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

export interface StartOptions {
  dataDir?: string;
  /** Storage for world documents (tests wrap it to slow down or fail loads). */
  platform?: Platform;
  now?: () => number;
  revalidateMs?: number;
}

/**
 * Wraps the platform so every read of a world document database first waits for `gate(params)` (when it returns a
 * promise): lets tests hold a document mid-load, or fail its load.
 */
export function gatedPlatform(gate: (params?: Parameters<Db['all']>[1]) => Promise<void> | null | undefined, base: Platform = nodePlatform): Platform {
  return {
    fs: base.fs,
    async openDb(path) {
      const db = await base.openDb(path);
      if (!path.includes(join('worlds', ''))) return db;
      const gated: Db = {
        exec: (sql) => db.exec(sql),
        run: (sql, params) => db.run(sql, params),
        close: () => db.close(),
        async all<T>(sql: string, params?: Parameters<Db['all']>[1]) {
          await gate(params);
          return db.all<T>(sql, params);
        },
      };
      return gated;
    },
  };
}

/** A real server on an ephemeral port: HTTP API + sync, data in a temp directory. */
export async function startServer(opts: StartOptions = {}) {
  const dir = opts.dataDir ?? (await mkdtemp(join(tmpdir(), 'worldstack-server-')));
  const db = await nodePlatform.openDb(join(dir, 'server.sqlite'));
  await migrateServer(db);
  const ws = createWorldStackServer({
    db, adminSetupToken: 'test-setup', publicUrl: 'http://localhost', dataDir: dir, platform: opts.platform ?? nodePlatform,
    ...(opts.now && { now: opts.now }), ...(opts.revalidateMs && { revalidateMs: opts.revalidateMs }),
  });
  const http = serve({ fetch: ws.app.fetch, port: 0, hostname: '127.0.0.1' }) as import('node:http').Server;
  await new Promise<void>((r) => (http.listening ? r() : http.once('listening', () => r())));
  ws.attach(http);
  const base = `127.0.0.1:${(http.address() as AddressInfo).port}`;
  const providers: HocuspocusProvider[] = [];

  async function api(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(`http://${base}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  }

  /** Connects a client doc (pass one to sync edits made before connecting); `ready` resolves once synced, or rejects if authentication fails. */
  function connect(name: string, token: string, doc = new Y.Doc()) {
    let failed: string | undefined;
    let synced = false;
    /** Reasons the server gave for refusing this client's updates (it closes the document after each). */
    const rejections: string[] = [];
    const provider = new HocuspocusProvider({
      url: `ws://${base}/sync`,
      name,
      token,
      document: doc,
      onSynced: () => {
        synced = true;
      },
      onAuthenticationFailed: ({ reason }) => {
        failed = reason || 'denied';
      },
      onStateless: ({ payload }) => {
        const message = JSON.parse(payload) as { type?: string; reason?: string };
        if (message.type === 'rejected') rejections.push(message.reason ?? '');
      },
    });
    providers.push(provider);
    return {
      doc,
      provider,
      rejections,
      rejected: () => until(() => rejections.length > 0).then(() => rejections[0]!),
      get failed() {
        return failed;
      },
      ready: () => until(() => synced || failed !== undefined).then(() => {
        if (failed) throw new Error(`auth failed: ${failed}`);
      }),
      denied: () => until(() => failed !== undefined).then(() => failed!),
    };
  }

  /** Reads a document as the server currently holds it. */
  async function serverDoc<T>(name: string, read: (doc: Y.Doc) => T): Promise<T> {
    const conn = await ws.sync.hocuspocus.openDirectConnection(name);
    try {
      let out!: T;
      await conn.transact((d) => {
        out = read(d);
      });
      return out;
    } finally {
      await conn.disconnect();
    }
  }

  async function stop(removeData = true) {
    for (const p of providers) p.destroy();
    await ws.close();
    await new Promise((r) => http.close(() => r(null)));
    await db.close();
    if (removeData) await rm(dir, { recursive: true, force: true });
  }

  return { dir, api, connect, serverDoc, stop, sync: ws.sync, syncUrl: `ws://${base}/sync` };
}
