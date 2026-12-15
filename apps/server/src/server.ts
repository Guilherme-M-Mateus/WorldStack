import type { Server } from 'node:http';
import { Queue } from '@worldstack/storage';
import type { Db, Platform } from '@worldstack/storage';
import { createApp } from './app.js';
import type { ServerOptions } from './app.js';
import { createSync } from './sync.js';
import type { Sync } from './sync.js';

export interface WorldStackServerOptions extends Omit<ServerOptions, 'queue' | 'onAccessChange' | 'onSessionsRevoked' | 'onNotesShareChange'> {
  db: Db;
  dataDir: string;
  platform: Platform;
  /** How often open sync connections are re-checked (default 60 s; tests shorten it). */
  revalidateMs?: number;
}

/**
 * The HTTP API and the sync server wired together: one queue for the server database, and the API's access hooks
 * closing sync connections that lost access. `attach` adds sync to the HTTP server the API is served on.
 */
export function createWorldStackServer(opts: WorldStackServerOptions): {
  app: ReturnType<typeof createApp>;
  sync: Sync;
  attach(server: Server): void;
  close(): Promise<void>;
} {
  const queue = new Queue();
  const sync = createSync({ db: opts.db, queue, dataDir: opts.dataDir, platform: opts.platform, ...(opts.now ? { now: opts.now } : {}), ...(opts.revalidateMs ? { revalidateMs: opts.revalidateMs } : {}) });
  const app = createApp({
    ...opts,
    queue,
    publicImage: sync.publicImage,
    extraDocs: sync.extraDocs,
    onAccessChange: (w, u) => sync.onAccessChange(w, u),
    onSessionsRevoked: (u) => sync.onSessionsRevoked(u),
    onNotesShareChange: (w, u) => sync.onNotesShareChange(w, u),
  });
  return { app, sync, attach: (server) => sync.attach(server), close: () => sync.close() };
}
