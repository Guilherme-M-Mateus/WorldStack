import { once } from 'node:events';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { createAdaptorServer } from '@hono/node-server';
import { nodePlatform } from '@worldstack/storage/node';
import { migrateServer } from './db.js';
import { createWorldStackServer } from './server.js';

const { PUBLIC_URL, ADMIN_SETUP_TOKEN, DATA_DIR = './data', PORT = '3000' } = process.env;
if (!PUBLIC_URL || !URL.canParse(PUBLIC_URL) || !/^https?:\/\//.test(PUBLIC_URL) ||
    new URL(PUBLIC_URL).origin !== PUBLIC_URL.replace(/\/$/, '')) {
  throw Error('PUBLIC_URL must be an HTTP(S) origin without a path');
}
if (!ADMIN_SETUP_TOKEN || ADMIN_SETUP_TOKEN.trim().length < 32) throw Error('ADMIN_SETUP_TOKEN must have at least 32 characters');
if (!DATA_DIR.trim()) throw Error('DATA_DIR must be a directory');
if (!/^\d+$/.test(PORT) || Number(PORT) < 1 || Number(PORT) > 65535) throw Error('Invalid PORT');

await nodePlatform.fs.mkdir(DATA_DIR);
const db = await nodePlatform.openDb(join(DATA_DIR, 'server.sqlite'));
try {
  await migrateServer(db);
  const server = createWorldStackServer({
    db, dataDir: DATA_DIR, platform: nodePlatform, publicUrl: PUBLIC_URL, adminSetupToken: ADMIN_SETUP_TOKEN,
  });
  const http = createAdaptorServer({ fetch: server.app.fetch }) as Server;
  server.attach(http);
  try {
    http.listen(Number(PORT));
    await once(http, 'listening');
    console.log(`WorldStack listening on port ${PORT}`);
    await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
    await new Promise<void>((resolve) => http.close(() => resolve()));
  } finally {
    await server.close();
  }
} finally {
  await db.close();
}
