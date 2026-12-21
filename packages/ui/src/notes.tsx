import { useEffect, useState } from 'react';
import * as C from '@worldstack/core';
import type * as Y from 'yjs';
import type { Member } from '@worldstack/sync-client';
import { RichBody } from './body.js';
import { editable, openMenu } from './menu.js';
import type { Context } from './workspace.js';

/** Assigns an entry to current players. A secret entry's owners take effect when it is published. */
export function PlayedBy({ ctx, id }: { ctx: Context; id: string }) {
  const { world, sync, can, run, members, view } = ctx;
  const published = !!C.getEntry(world.index, id);
  const owner = published ? world.index : view.gm;
  const players = members.filter((m) => m.role === 'player');
  // Owners who left or were demoted have no checkbox; drop them so assign() accepts the next change.
  const current = ((owner && C.getEntry(owner, id)?.owners) || []).filter((u) => players.some((p) => p.userId === u));
  if (!sync || !owner || !can() || !C.manager(ctx.audience)) return null;
  return (
    <fieldset>
      <legend>Played by</legend>
      {players.map((m) => (
        <label key={m.userId}>
          <input
            type="checkbox"
            checked={current.includes(m.userId)}
            onChange={(e) => {
              const on = e.target.checked; // read now: a controlled input reverts before run executes
              run(() => {
                if (!can()) return;
                const next = on ? [...current, m.userId] : current.filter((u) => u !== m.userId);
                C.assign(owner, id, next, players.map((p) => p.userId));
              });
            }}
          />
          {m.username}
        </label>
      ))}
      {!players.length && <small>No players have joined yet</small>}
      {!published && <small>Assignment takes effect when this entry is published.</small>}
    </fieldset>
  );
}

/** Private notes. Only the author edits; a manager reads them only while the author has them shared. */
export function Notes({ ctx, userId }: { ctx: Context; userId: string }) {
  const { world, sync, run, preview, revision } = ctx;
  const key = 'notes/' + userId;
  const mine = sync ? userId === sync.userId : userId === 'local';
  const [member, setMember] = useState<Member | undefined>();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [doc, setDoc] = useState<Y.Doc>();
  const [loaded, setLoaded] = useState(!sync);
  // Consent always comes from a fresh member list, never from a cached document.
  useEffect(() => {
    if (!sync) return;
    let live = true;
    const refresh = () =>
      run(async () => {
        const m = (await sync.members()).find((x) => x.userId === userId);
        if (!live) return;
        setMember(m);
        if (mine) setChecked(!!m?.notesShared);
        setLoaded(true);
      });
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [sync, userId, revision]);
  const open = !preview && loaded && (mine || (!!member?.notesShared && C.manager(ctx.audience)));
  useEffect(() => {
    if (!open) return setDoc(undefined);
    let live = true;
    run(async () => {
      const d = await world.named(key);
      if (live) setDoc(d);
    });
    return () => {
      live = false;
      setDoc(undefined);
    };
  }, [world, key, open]);
  const writable = () =>
    mine && !preview && world.health.ok && world.access === 'readwrite' && (!sync || sync.canWrite(key));
  function share(next: boolean) {
    run(async () => {
      setBusy(true);
      setChecked(next);
      try {
        await sync!.shareNotes(next);
      } catch (error) {
        setChecked(!next);
        throw error;
      } finally {
        setBusy(false);
      }
    });
  }
  return (
    <section
      className="table-pane"
      aria-label="Notes"
      onContextMenu={(e) => {
        if (editable(e.target)) return;
        const can = mine && !!sync && !busy && loaded && writable();
        openMenu(e, [
          can && {
            label: checked ? 'Stop sharing with GM' : 'Let GM read my notes',
            icon: checked ? 'shield' : 'eye',
            onSelect: () => share(!checked),
          },
        ], 'Notes');
      }}
    >
      <h1>{mine ? 'Notes' : 'Notes · ' + (member?.username ?? '')}</h1>
      {mine && sync && (
        <label>
          <input
            type="checkbox"
            checked={checked}
            disabled={busy || !loaded || !writable()}
            onChange={(e) => share(e.target.checked)}
          />
          GM can read my notes
        </label>
      )}
      {!open ? (
        <p>{loaded ? 'These notes are not shared with you.' : 'Opening…'}</p>
      ) : doc ? (
        <RichBody ctx={ctx} fragment={C.entityBody(doc)} label="Notes" writable={writable} />
      ) : (
        <p>Opening…</p>
      )}
    </section>
  );
}
