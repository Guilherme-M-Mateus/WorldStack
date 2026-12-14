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

/** Wraps nodePlatform so every Db's `run` throws while `failing.on` is true, and `exec` throws for SQL in `failing.exec`. */
export function failingPlatform(): { platform: Platform; failing: { on: boolean; exec: string[] } } {
  const failing = { on: false, exec: [] as string[] };
  const platform: Platform = {
    fs: nodePlatform.fs,
    async openDb(path) {
      const db = await nodePlatform.openDb(path);
      return {
        exec: async (sql) => {
          if (failing.exec.includes(sql)) {
            if (sql === 'ROLLBACK') await db.exec(sql); // SQLite already rolled back; only the report fails
            throw new Error(`injected ${sql} failure`);
          }
          return db.exec(sql);
        },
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
