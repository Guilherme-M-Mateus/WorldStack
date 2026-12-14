/** Platform boundary: storage logic is plain TypeScript; Node (tests, server, CLI) and Tauri (desktop) supply these. */

export type SqlValue = string | number | bigint | null | Uint8Array;

/**
 * One SQLite connection, not a pool: every call must run on the same connection. Storage relies on that for the
 * EXCLUSIVE file lock held until close, for per-connection pragmas (locking_mode, synchronous), and for
 * transactions whose BEGIN, statements and COMMIT arrive as separate calls.
 */
export interface Db {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly SqlValue[]): Promise<void>;
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  close(): Promise<void>;
}

export interface Fs {
  /** Recursive; succeeds if the directory already exists. */
  mkdir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readdir(path: string): Promise<string[]>;
  copyFile(from: string, to: string): Promise<void>;
  /** Replaces `to` if it exists. */
  rename(from: string, to: string): Promise<void>;
  /** Size of a file in bytes. */
  size(path: string): Promise<number>;
  /** Recursive; succeeds if the path does not exist. */
  remove(path: string): Promise<void>;
}

export interface Platform {
  fs: Fs;
  openDb(path: string): Promise<Db>;
}

/**
 * Forward slashes work on every platform both Node and Tauri run on. A leading `//` (Windows UNC share) is kept
 * only when the first part starts with it, so `join('/', 'x')` is `/x`.
 */
export const join = (...parts: string[]): string => {
  const unc = parts[0]?.startsWith('//') ?? false;
  return (unc ? '/' : '') + parts.join('/').replace(/\/{2,}/g, '/');
};

export class StorageError extends Error {
  override name = 'StorageError';
}

/** One entity doc could not be decoded; the rest of the world still works. */
export class EntityLoadError extends StorageError {
  override name = 'EntityLoadError';
  constructor(readonly entityId: string, cause: unknown) {
    super(`Entity ${entityId} could not be loaded`, { cause });
  }
}
