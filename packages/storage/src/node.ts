import * as fsp from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { Platform } from './ports.js';

/** Node implementation of the storage ports (tests, server, CLI). Uses the built-in node:sqlite. */
export const nodePlatform: Platform = {
  fs: {
    mkdir: async (p) => {
      await fsp.mkdir(p, { recursive: true });
    },
    exists: (p) => fsp.access(p).then(() => true, () => false),
    readFile: async (p) => new Uint8Array(await fsp.readFile(p)),
    writeFile: (p, data) => fsp.writeFile(p, data),
    readdir: (p) => fsp.readdir(p),
    copyFile: (from, to) => fsp.copyFile(from, to),
    rename: (from, to) => fsp.rename(from, to),
    size: async (p) => (await fsp.stat(p)).size,
    remove: (p) => fsp.rm(p, { recursive: true, force: true }),
  },
  async openDb(path) {
    const db = new DatabaseSync(path);
    const args = (params: readonly unknown[] = []) => params as SQLInputValue[];
    return {
      exec: async (sql) => {
        db.exec(sql);
      },
      run: async (sql, params) => {
        db.prepare(sql).run(...args(params));
      },
      all: async <T>(sql: string, params?: readonly unknown[]) => db.prepare(sql).all(...args(params)) as T[],
      close: async () => {
        db.close();
      },
    };
  },
};
