import type * as Y from 'yjs';
import { DocStore, Queue, join, migrate } from '@worldstack/storage';
import type { Db, Platform } from '@worldstack/storage';

interface Open {
  db: Db;
  queue: Queue;
  store: DocStore;
}

/**
 * Stores each world's documents in its own SQLite file, `<dataDir>/worlds/<world>/docs.sqlite`, using the storage
 * package's DocStore (every update is a row; failed writes keep their bytes and are retried by `heal`).
 * shortcut: a world's file stays open until close() or deleteWorld(); add idle closing if servers host many worlds.
 */
export class WorldDocs {
  readonly #open = new Map<string, Promise<Open>>();
  /** Worlds deleted since start: never opened (re-created) again unless `worldExists` says the world is back. */
  readonly #deleted = new Set<string>();

  constructor(
    private readonly dataDir: string,
    private readonly platform: Platform,
    private readonly onError: (e: unknown) => void = (e) => console.error(e),
    private readonly worldExists: (world: string) => Promise<boolean> = async () => false,
  ) {}

  #dir(world: string): string {
    return join(this.dataDir, 'worlds', world);
  }

  #get(world: string): Promise<Open> {
    let open = this.#open.get(world);
    if (!open) {
      open = (async () => {
        if (this.#deleted.has(world)) {
          // late writers of a deleted world must not create it again; a world put online again under its id may
          if (!(await this.worldExists(world))) throw new Error('This world was deleted');
          this.#deleted.delete(world);
        }
        await this.platform.fs.mkdir(this.#dir(world));
        const db = await this.platform.openDb(join(this.#dir(world), 'docs.sqlite'));
        try {
          await migrate(db);
        } catch (e) {
          await db.close().catch(() => {});
          throw e;
        }
        const queue = new Queue(this.onError);
        return { db, queue, store: new DocStore(db, queue) };
      })();
      open.catch(() => this.#open.delete(world));
      this.#open.set(world, open);
    }
    return open;
  }

  /** Loads the stored state of `name` into `doc` and keeps persisting its later updates. Returns a detach function. */
  async load(world: string, name: string, doc: Y.Doc): Promise<() => void> {
    const { store } = await this.#get(world);
    await store.load(name, doc);
    return store.attach(name, doc);
  }

  async names(world: string) {
    const { db, queue } = await this.#get(world);
    return queue.run(() => db.all<{ doc: string }>("SELECT DISTINCT doc FROM updates"));
  }

  /** Waits for every write of `world`; rejects with the first failure (after retrying unwritten bytes). */
  async flush(world: string): Promise<void> {
    const open = this.#open.get(world);
    if (!open) return;
    const { store, queue } = await open;
    store.heal();
    await queue.flush();
  }

  /** Closes and deletes everything stored for `world`. Callers must unload its documents first. */
  async deleteWorld(world: string): Promise<void> {
    this.#deleted.add(world);
    const open = await this.#open.get(world)?.catch(() => undefined);
    this.#open.delete(world);
    if (open) {
      await open.queue.idle();
      await open.queue.run(() => open.db.close());
    }
    await this.platform.fs.remove(this.#dir(world));
  }

  async close(): Promise<void> {
    const all = [...this.#open.values()];
    this.#open.clear();
    for (const open of all) {
      const { db, queue, store } = await open;
      store.heal();
      await queue.idle();
      await queue.run(() => db.close());
    }
  }
}
