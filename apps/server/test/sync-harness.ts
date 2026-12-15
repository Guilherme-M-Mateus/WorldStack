import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { nodePlatform } from '@worldstack/storage/node';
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

/** A real server on an ephemeral port: HTTP API + sync, data in a temp directory. */
export async function startServer(dataDir?: string) {
  const dir = dataDir ?? (await mkdtemp(join(tmpdir(), 'worldstack-server-')));
  const db = await nodePlatform.openDb(join(dir, 'server.sqlite'));
  await migrateServer(db);
  const ws = createWorldStackServer({ db, publicUrl: 'http://localhost', dataDir: dir, platform: nodePlatform });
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

  /** Connects a client doc; resolves once synced, or rejects if authentication fails. */
  function connect(name: string, token: string) {
    const doc = new Y.Doc();
    let failed: string | undefined;
    let synced = false;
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
    });
    providers.push(provider);
    return {
      doc,
      provider,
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

  return { dir, api, connect, serverDoc, stop, sync: ws.sync };
}
