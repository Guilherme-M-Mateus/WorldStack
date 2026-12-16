import { tableView } from './table-view.js';
import { playerMarkdown, manager, type Audience } from '@worldstack/core';
import { stringify } from 'yaml';
import {
  MAP_TYPE, MirrorParseError, applyEntityFile, applyMapSidecar, entityToMarkdown, fileName, getEntry, listEntries,
  listTypes, mapSidecar, mirrorContext, parseEntityFile, parseMapSidecar, renameEntity,
} from '@worldstack/core';
import type { EntityFile, IndexEntry, MirrorContext, TypeDef } from '@worldstack/core';
import type * as Y from 'yjs';
import { join } from './ports.js';
import type { Fs } from './ports.js';
import type { WorldStore } from './world-store.js';

/** What the mirror last wrote to a file. `entity` is an entity id, or `type:<id>` for `_types/*.yaml`. */
export interface MirrorRow {
  path: string;
  entity: string;
  text: string;
}

export interface MirrorRows {
  audience():Promise<string|undefined>;
  remember(key:string):Promise<void>;
  rows(): Promise<MirrorRow[]>;
  put(row: MirrorRow): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface MirrorOptions {
  audience?:()=>Audience|undefined;
  /** Whether file edits to this entity (undefined: creating one) may be imported. Default: the world is writable. */
  canWrite?: (entityId?: string) => boolean;
  /** Wait after a change before writing files (default 1000 ms). */
  delayMs?: number;
  onError?: (e: unknown) => void;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const TYPES = '_types';

/** Where each entity's file goes: `<Type>/<Name>.md`; on clashes the older entity keeps the plain name. */
function layout(entries: IndexEntry[], types: TypeDef[]): { folders: Map<string, string>; paths: Map<string, { path: string; withName: boolean }> } {
  const folders = new Map<string, string>();
  const taken = new Set<string>([TYPES.toLowerCase()]);
  for (const t of [...types].sort((a, b) => a.id.localeCompare(b.id))) {
    let folder = fileName(t.name);
    for (let n = 2; taken.has(folder.toLowerCase()); n++) folder = `${fileName(t.name)} (${n})`;
    taken.add(folder.toLowerCase());
    folders.set(t.id, folder);
  }
  const paths = new Map<string, { path: string; withName: boolean }>();
  const used = new Set<string>();
  for (const e of [...entries].sort((a, b) => a.id.localeCompare(b.id))) {
    const folder = folders.get(e.typeId);
    if (!folder) continue;
    let stem = fileName(e.name);
    // case-insensitive: two names differing only in case would be one file on macOS and Windows
    for (let n = 2; used.has(`${folder}/${stem}`.toLowerCase()); n++) stem = `${fileName(e.name)} (${n})`;
    used.add(`${folder}/${stem}`.toLowerCase());
    paths.set(e.id, { path: `${folder}/${stem}.md`, withName: stem !== e.name });
  }
  return { folders, paths };
}

const sidecarOf = (md: string) => md.replace(/\.md$/, '.map.json');
const stemOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');
const nameOf = (f: EntityFile, path: string) => (typeof f.front.name === 'string' && f.front.name.trim() ? f.front.name.trim() : stemOf(path));

/**
 * Keeps `<world>/<Type>/<Name>.md` files in step with the world (foundation spec §3). The database stays the
 * source of truth: a file is only overwritten while it still holds what the mirror last wrote; a file the user
 * changed is imported by `scan()` first, and one that doesn't parse is left alone and listed in `problems`.
 */
export class Mirror {
  /** Path → what could not be imported from it. */
  readonly problems = new Map<string, string[]>();
  #rows = new Map<string, MirrorRow>();
  #dirty = new Set<string>();
  #all = true;
  #force = new Set<string>();
  #hold = new Set<string>();
  #sig = '';
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy: Promise<void> = Promise.resolve();
  #off: (() => void) | undefined;
  #stopped = false;
  readonly #canWrite: (entityId?: string) => boolean;

  constructor(
    private readonly world: WorldStore,
    private readonly fs: Fs,
    private readonly store: MirrorRows,
    private readonly options: MirrorOptions = {},
  ) {
    this.#canWrite = (id) =>
      this.#current() &&
      (options.canWrite?.(id) ?? world.access === 'readwrite') &&
      (manager(this.#audience) ||
        (this.#audience.role === 'player' &&
          !!id &&
          !!getEntry(world.index, id)?.owners.includes(this.#audience.userId)));
  }
  #audience: Audience = { role: 'owner' };
  #actual() {
    return this.options.audience ? this.options.audience() : ({ role: 'owner' } as const);
  }
  #current() {
    return JSON.stringify(this.#actual()) === JSON.stringify(this.#audience);
  }
  async #refresh(scan: boolean) {
    const audience = this.#actual();
    if (!audience) {
      this.#all = true;
      return;
    }
    this.#audience = audience;
    const key = JSON.stringify(audience);
    const previous = await this.store.audience();
    const changed = previous ? previous !== key : !manager(audience);
    if (changed) {
      this.#all = true;
      for (const path of this.#rows.keys()) this.#force.add(path);
    } else if (scan) await this.#import();
    if (!this.#current()) return;
    await this.#write();
    if (this.#current() && previous !== key) await this.store.remember(key);
  }

  /** Loads what was last written, then writes every file that is missing or out of date. */
  async start(): Promise<void> {
    for (const r of await this.store.rows()) this.#rows.set(r.path, r);
    this.#off = this.world.onReplicaChange((name, update) => {
      if (!update) return; // a doc was loaded or released, nothing changed
      if (name === 'index') {
        // names and types appear in other entities' files too: rewrite everything when they change
        const sig = JSON.stringify([
          listEntries(this.world.index).map((e) => [e.id, e.name, e.typeId, e.exists]),
          listTypes(this.world.index),
        ]);
        if (sig !== this.#sig) this.#all = true;
        this.#sig = sig;
      } else if (name === 'gm-index' || name.startsWith('known/')) this.#all = true;
      else if (name.startsWith('entity/')) this.#dirty.add(name.split('/')[1]!);
      else return;
      this.#schedule();
    });
    await this.flush();
  }

  /** Stops writing; waits for a write or scan in progress. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#off?.();
    await this.#busy;
  }

  #schedule(): void {
    if (this.#stopped) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.flush().catch((e: unknown) => this.options.onError?.(e));
    }, this.options.delayMs ?? 1000);
  }

  #serial(task: () => Promise<void>): Promise<void> {
    const run = this.#busy.then(() => (this.#stopped ? undefined : task()));
    this.#busy = run.catch(() => {});
    return run;
  }

  /** Writes every pending change now. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    return this.#serial(() => this.#refresh(false));
  }

  /** Imports files changed outside the app, then writes what is pending. Call on window focus and every few seconds. */
  scan(): Promise<void> {
    return this.#serial(() => this.#refresh(true));
  }

  async #read(path: string): Promise<string | undefined> {
    const abs = join(this.world.dir, path);
    return (await this.fs.exists(abs)) ? decoder.decode(await this.fs.readFile(abs)) : undefined;
  }

  /** Writes `text` to `path` unless the user changed the file since the mirror last wrote it. */
  async #put(path: string, entity: string, text: string): Promise<void> {
    if (!this.#current()) return;
    const row = this.#rows.get(path);
    const force = this.#force.delete(path);
    if (!force && row?.text === text && row.entity === entity) return;
    const disk = await this.#read(path);
    if (!force && (this.#hold.has(path) || (row ? disk !== row.text : disk !== undefined && disk !== text)))
      return;
    const abs = join(this.world.dir, path);
    await this.fs.mkdir(abs.slice(0, abs.lastIndexOf('/')));
    // a whole file or none: other programs may be reading it
    await this.fs.writeFile(abs + '.tmp', encoder.encode(text));
    await this.fs.rename(abs + '.tmp', abs);
    const next = { path, entity, text };
    this.#rows.set(path, next);
    await this.store.put(next);
  }

  /** Removes a file the mirror wrote, unless the user changed it since. */
  async #drop(path: string): Promise<void> {
    const row = this.#rows.get(path);
    if (!row || !this.#current()) return;
    if ((await this.#read(path)) === row.text) await this.fs.remove(join(this.world.dir, path));
    this.#rows.delete(path);
    this.#hold.delete(path);
    await this.store.remove(path);
  }

  async #write(): Promise<void> {
    const view = await tableView(this.world, this.#audience);
    const { index, entries } = view;
    const types = listTypes(index);
    const { paths } = layout(entries, types);
    const ctx = mirrorContext(index);
    const ids = this.#all ? entries.map((e) => e.id) : [...this.#dirty].filter((id) => paths.has(id));
    const full = this.#all;
    this.#all = false;
    this.#dirty.clear();
    for (const id of ids) {
      if (!this.#current()) {
        this.#all = true;
        return;
      }
      const at = paths.get(id);
      if (!at) continue;
      const entry = getEntry(index, id)!;
      let files: [string, string][];
      try {
        const doc = await view.doc(id, true);
        const snapshot = !getEntry(this.world.index, id);
        const text = view.gm
          ? entityToMarkdown(ctx, doc, at.withName, { gm: await this.world.named('entity/' + id + '/gm') })
          : playerMarkdown(ctx, entry, doc, view.k?.snippets ?? [], snapshot, at.withName);
        files = [[at.path, text]];
        if (entry.typeId === MAP_TYPE && (!snapshot || view.gm))
          files.push([sidecarOf(at.path), mapSidecar(ctx, doc)]);
      } catch (e) {
        this.options.onError?.(e); // a corrupt entity: the rest of the mirror still works
        continue;
      }
      for (const row of [...this.#rows.values()]) {
        if (row.entity === id && !files.some(([p]) => p === row.path)) await this.#drop(row.path);
      }
      for (const [path, text] of files) await this.#put(path, id, text);
    }
    if (!full || !this.#current()) return;
    const live = new Set(entries.map((e) => e.id));
    for (const t of types) live.add(`type:${t.id}`);
    for (const row of [...this.#rows.values()]) if (!live.has(row.entity)) await this.#drop(row.path);
    for (const t of types) {
      const fields = t.fields.map((f) => ({ label: f.label, kind: f.kind, options: f.options, gmOnly: f.gmOnly }));
      const def = { id: t.id, name: t.name, icon: t.icon, color: t.color, fields };
      const path = `${TYPES}/${fileName(t.name)}.yaml`;
      for (const row of [...this.#rows.values()])
        if (row.entity === `type:${t.id}` && row.path !== path) await this.#drop(row.path);
      await this.#put(
        path,
        `type:${t.id}`,
        `# Written by WorldStack for reference; edit types in the app.\n${stringify(def, { lineWidth: 0 })}`,
      );
    }
  }

  /** The entity's loaded doc: imports are real edits, so they go through the tracked doc and get saved. */
  #doc(id: string): Promise<Y.Doc> {
    // shortcut: an imported entity stays loaded until the world closes; release it if large imports use too much memory
    return this.world.entity(id);
  }

  /** Applies a file's changes; renames the entity only when the user changed the name (file name or `name:`). */
  async #applyEntity(
    ctx: MirrorContext,
    id: string,
    base: { path: string; file: EntityFile } | undefined,
    path: string,
    theirs: EntityFile,
  ): Promise<string[]> {
    const doc = await this.#doc(id);
    const gm = manager(this.#audience) ? await this.world.named('entity/' + id + '/gm') : undefined;
    const owner = getEntry(this.world.index, id) ? this.world.index : await this.world.named('gm-index');
    if (!this.#canWrite(id)) return ['Editing permission lost'];
    const problems = applyEntityFile(ctx, doc, base?.file, theirs, { owner, ...(gm && { gm }) });
    const name = nameOf(theirs, path);
    if (name !== (base && nameOf(base.file, base.path)) && name !== getEntry(owner, id)?.name)
      renameEntity(owner, doc, name);
    return problems;
  }

  #report(path: string, problems: string[]): void {
    if (problems.length) {
      this.problems.set(path, problems);
      this.#hold.add(path); // keep the user's text (and the problem in view) until they change the file again
    } else {
      this.problems.delete(path);
      this.#hold.delete(path);
    }
  }

  async #import(): Promise<void> {
    const writable = this.world.access === 'readwrite';
    const untracked = await this.#untracked();
    const mds = [...this.#rows.values()].filter((r) => r.path.endsWith('.md') && !r.path.startsWith(TYPES + '/'));
    let missing = 0;
    for (const r of mds) if ((await this.#read(r.path)) === undefined) missing++;
    // the whole mirror is gone (folder moved or emptied): write it again rather than trash every entity
    const gone = mds.length > 1 && missing === mds.length && untracked.length === 0;
    // renamed and new files first, so a renamed file is not taken for a deleted one
    if (writable) await this.#adopt(untracked);
    const { index } = await tableView(this.world, this.#audience);
    const tracked = [...this.#rows.values()];
    const disk = new Map<string, string | undefined>();
    for (const r of tracked) disk.set(r.path, await this.#read(r.path));
    let ctx = mirrorContext(index);
    for (const row of tracked) {
      if (!this.#current()) return;
      const text = disk.get(row.path);
      if (text === row.text || row.path.startsWith(TYPES + '/')) continue;
      const id = row.entity;
      const known = !!getEntry(index, id);
      if (text === undefined) {
        this.problems.delete(row.path);
        if (row.path.endsWith('.md') && known && !gone && writable && this.#canWrite(id)) {
          for (const r of tracked) if (r.entity === id && r.path !== row.path) await this.#drop(r.path);
          await this.world.trashEntity(id);
          ctx = mirrorContext(index);
        }
        this.#rows.delete(row.path);
        this.#hold.delete(row.path);
        await this.store.remove(row.path);
        this.#all = true;
        continue;
      }
      if (!known || !writable || !this.#canWrite(id)) {
        this.#force.add(row.path); // not the user's to change here: put the app's version back
        this.problems.delete(row.path);
        this.#dirty.add(id);
        continue;
      }
      try {
        const problems = row.path.endsWith('.map.json')
          ? applyMapSidecar(ctx, await this.#doc(id), parseMapSidecar(row.text), parseMapSidecar(text))
          : await this.#applyEntity(
              ctx,
              id,
              { path: row.path, file: parseEntityFile(row.text) },
              row.path,
              parseEntityFile(text),
            );
        this.#report(row.path, problems);
      } catch (e) {
        if (!(e instanceof MirrorParseError)) throw e;
        this.problems.set(row.path, [`cannot read this file: ${e.message}`]);
        continue; // left as it is, not overwritten, until it parses again
      }
      // the file is the new base; rewriting it puts it in the app's own spelling
      const next = { ...row, text };
      this.#rows.set(row.path, next);
      await this.store.put(next);
      this.#dirty.add(id);
      ctx = mirrorContext(index);
    }
  }

  /** `.md` files in type folders that the mirror didn't write: new or renamed. */
  async #untracked(): Promise<[string, string][]> {
    const out: [string, string][] = [];
    for (const [typeId, folder] of layout([], listTypes(this.world.index)).folders) {
      const dir = join(this.world.dir, folder);
      if (!(await this.fs.exists(dir))) continue;
      for (const file of (await this.fs.readdir(dir)).sort()) {
        if (file.endsWith('.md') && !this.#rows.has(`${folder}/${file}`)) out.push([typeId, `${folder}/${file}`]);
      }
    }
    return out;
  }

  async #adopt(files: [string, string][]): Promise<void> {
    for (const [typeId, path] of files) {
      if (!this.#current()) return;
      const { index } = await tableView(this.world, this.#audience);
      const text = (await this.#read(path)) ?? '';
      let theirs: EntityFile;
      try {
        theirs = parseEntityFile(text);
      } catch (e) {
        if (!(e instanceof MirrorParseError)) throw e;
        this.problems.set(path, [`cannot read this file: ${e.message}`]);
        continue;
      }
      const ctx = mirrorContext(index);
      const claimed = typeof theirs.front.id === 'string' ? theirs.front.id : undefined;
      const entry = claimed ? getEntry(index, claimed) : undefined;
      if (entry && entry.typeId === typeId) {
        // a known id under a new path: the file was renamed or moved, unless its old file is still there (a copy)
        const old = [...this.#rows.values()].find((r) => r.entity === entry.id && r.path.endsWith('.md'));
        if (old && (await this.#read(old.path)) !== undefined) {
          this.problems.set(path, [`has the same id as ${old.path}; remove the id line to make it a new entity`]);
          continue;
        }
        if (!this.#canWrite(entry.id)) continue;
        const problems = await this.#applyEntity(
          ctx,
          entry.id,
          old && { path: old.path, file: parseEntityFile(old.text) },
          path,
          theirs,
        );
        if (old) {
          this.#rows.delete(old.path);
          this.#hold.delete(old.path);
          this.problems.delete(old.path);
          await this.store.remove(old.path);
        }
        await this.#adopted(path, entry.id, text, problems);
        continue;
      }
      if (entry) {
        this.problems.set(path, ['type can only be changed in the app']);
        continue;
      }
      if (!this.#canWrite(undefined)) continue;
      const doc = await this.world.createTableEntity(typeId, nameOf(theirs, path));
      const id = doc.getMap('meta').get('id') as string;
      const problems = await this.#applyEntity(
        mirrorContext((await tableView(this.world, this.#audience)).index),
        id,
        undefined,
        path,
        theirs,
      );
      await this.#adopted(path, id, text, problems);
    }
  }

  async #adopted(path: string, id: string, text: string, problems: string[]): Promise<void> {
    const row = { path, entity: id, text };
    this.#rows.set(path, row);
    await this.store.put(row);
    this.#report(path, problems);
    this.#all = true; // a new or renamed name changes how other files refer to it
  }
}

