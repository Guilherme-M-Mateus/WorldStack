import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { Platform } from '../src/index.js';
import { nodePlatform } from '../src/node.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** A fresh temp directory, deleted after the test. */
export async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'worldstack-'));
  dirs.push(d);
  return d;
}

/** Wraps nodePlatform so every Db's `run` throws while `failing.on` is true. */
export function failingPlatform(): { platform: Platform; failing: { on: boolean } } {
  const failing = { on: false };
  const platform: Platform = {
    fs: nodePlatform.fs,
    async openDb(path) {
      const db = await nodePlatform.openDb(path);
      return {
        exec: (sql) => db.exec(sql),
        run: async (sql, params) => {
          if (failing.on) throw new Error('injected write failure');
          return db.run(sql, params);
        },
        all: (sql, params) => db.all(sql, params),
        close: () => db.close(),
      };
    },
  };
  return { platform, failing };
}
