import { StorageError, join } from './ports.js';
import type { Db, Fs } from './ports.js';
import type { Queue } from './queue.js';

/** Content-addressed files in `.worldstack/assets/`, named `<sha256>.<ext>` and listed in the `assets` table. */
export class Assets {
  constructor(private readonly dir: string, private readonly fs: Fs, private readonly db: Db, private readonly queue: Queue) {}

  /** Stores bytes once under their sha256 and returns the hash. */
  async put(bytes: Uint8Array, extension: string): Promise<string> {
    const ext = extension.toLowerCase();
    if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new StorageError(`Bad asset extension: ${extension}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const { fs } = this;
    const path = join(this.dir, `${hash}.${ext}`);
    // A file of the wrong size is left over from an interrupted write: rewrite it. Write-then-rename keeps it whole.
    const complete = async () => (await fs.exists(path)) && (await fs.size(path)) === bytes.length;
    if (!(await complete())) {
      const tmp = `${path}.${crypto.randomUUID()}.tmp`; // unique, so concurrent puts of the same bytes don't collide
      await fs.writeFile(tmp, bytes);
      try {
        await fs.rename(tmp, path);
      } catch (e) {
        await fs.remove(tmp);
        if (!(await complete())) throw e; // e.g. Windows refusing to replace a file another put just wrote
      }
    }
    await this.queue.run(() => this.db.run('INSERT OR IGNORE INTO assets (hash, ext, size) VALUES (?, ?, ?)', [hash, ext, bytes.length]));
    return hash;
  }

  /** Absolute path of a stored asset, or undefined if this world doesn't have it. */
  async path(hash: string): Promise<string | undefined> {
    await this.queue.idle();
    const [row] = await this.db.all<{ ext: string }>('SELECT ext FROM assets WHERE hash = ?', [hash]);
    return row ? join(this.dir, `${hash}.${row.ext}`) : undefined;
  }
}

/** Copies every asset file from one assets folder to another, skipping temp files of interrupted writes. */
export async function copyAssets(fs: Fs, fromDir: string, toDir: string): Promise<void> {
  if (!(await fs.exists(fromDir))) return;
  for (const f of await fs.readdir(fromDir)) if (!f.endsWith('.tmp')) await fs.copyFile(join(fromDir, f), join(toDir, f));
}
