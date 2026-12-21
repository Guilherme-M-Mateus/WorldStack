import { Icon } from './icon.js';
import { useEffect, useState } from 'react';
import * as C from '@worldstack/core';
import * as Y from 'yjs';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/core';
import { RichBody } from './body.js';
import type { Context } from './workspace.js';

export function ViewAs({ ctx }: { ctx: Context }) {
  if (ctx.sync && !ctx.sync.canWrite('index')) return null;
  const v = ctx.audience;
  return (
    <label className={'view-as' + (v.role === 'owner' || v.role === 'gm' ? '' : ' previewing')} title="Preview the world as a player or viewer sees it">
      <Icon name="eye" />
      <span>View as</span>
      <select
        aria-label="View as"
        value={v.role === 'player' ? v.userId : v.role === 'viewer' ? 'viewer' : 'gm'}
        onChange={(e) => {
          const id = e.target.value;
          ctx.setAudience(id === 'viewer' || id === 'gm' ? { role: id } : { role: 'player', userId: id });
        }}
      >
        <option value="gm">GM</option>
        {ctx.members
          .filter((m) => m.role === 'player')
          .map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.username}
            </option>
          ))}
        <option value="viewer">Viewer</option>
      </select>
    </label>
  );
}

export function KnownBox({ ctx, snippets }: { ctx: Context; snippets: C.Snippet[] }) {
  return (
    <>
      {snippets.map(
        (s) =>
          s.kind === 'text' &&
          s.body && (
            <section key={s.snippetId} className="private-section">
              <strong>Known to you</strong>
              <RichBody ctx={ctx} label="Known to you" writable={() => false} fragment={s.body} />
            </section>
          ),
      )}
    </>
  );
}
function selection(editor: Editor) {
  const {
    doc,
    selection: { from, to, empty },
  } = editor.state;
  if (empty) throw Error('Select text first');
  const body = new Y.Doc().getXmlFragment('body');
  function copy(node: PMNode): Y.XmlElement | Y.XmlText {
    if (node.isText) {
      const t = new Y.XmlText();
      t.applyDelta([
        { insert: node.text!, attributes: Object.fromEntries(node.marks.map((m) => [m.type.name, m.attrs])) },
      ]);
      return t;
    }
    const e = new Y.XmlElement<Record<string, any>>(node.type.name);
    for (const [key, x] of Object.entries(node.attrs)) if (x != null) e.setAttribute(key, x);
    node.forEach((child) => e.push([copy(child)]));
    return e;
  }
  doc.slice(from, to, true).content.forEach((n) => body.push([copy(n)]));
  const check = () => {
    if (editor.isDestroyed || editor.state.doc !== doc || !editor.isEditable) throw Error('Select again');
  };
  return { body, check, cut: () => editor.view.dispatch(editor.state.tr.deleteRange(from, to)) };
}

export function Reveals({ ctx, entry, doc, gm }: { ctx: Context; entry: C.IndexEntry; doc: Y.Doc; gm: Y.Doc }) {
  const { world, sync, run, can } = ctx;
  const { id } = entry;
  const prep = entry.typeId === C.SESSION_TYPE;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [chosen, choose] = useState<string[]>([]);
  const [changed, setChanged] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const records = gm.getMap<C.Reveal>('reveals');
  const grants = [...records.values()];
  const players = ctx.members.filter((m) => m.role === 'player');
  const published = !!C.getEntry(world.index, id);
  const fields = C.getType(ctx.view.index, entry.typeId)?.fields ?? [];
  function source(kind: C.Reveal['kind'], fieldId?: string): C.Source | undefined {
    if (kind === 'entity') {
      const current = C.getEntry(world.index, id) ?? C.getEntry(ctx.view.gm!, id);
      if (current) return { kind, entry: current, doc };
    }
    if (kind === 'field' && fieldId && fields.some((f) => f.id === fieldId)) {
      const value = gm.getMap('fields').get(fieldId);
      if (value !== undefined) return { kind, fieldId, value };
    }
  }
  useEffect(() => {
    let live = true;
    run(async () => {
      const ids = [];
      for (const r of grants) {
        const s = source(r.kind, r.fieldId);
        if (s && (await C.sourceHash(s)) !== r.sourceHash) ids.push(r.snippetId);
      }
      if (live) setChanged(ids);
    });
    return () => {
      live = false;
    };
  }, [ctx.revision, gm]);
  const writable = () => can() && !!sync?.canWrite('entity/' + id + '/gm');
  function send(kind: C.Reveal['kind'], fieldId?: string, selected = false, prior?: C.Reveal) {
    run(async () => {
      if (!sync || !writable() || busy) return;
      const slice = selected && editor ? selection(editor) : undefined;
      if (selected && !slice) throw Error('Select text first');
      setBusy(true);
      try {
        const members = await sync.members();
        const failed: string[] = [],
          errors: string[] = [];
        for (const user of prior ? [prior.userId] : chosen) {
          const member = members.find((m) => m.userId === user);
          try {
            if (member?.role !== 'player') throw Error('Player no longer available');
            const known = await world.named('known/' + user);
            if (!writable()) throw Error('Permission lost');
            if (kind !== 'entity' && !C.getEntry(world.index, id) && !C.getEntry(known, id))
              throw Error('Share the entity snapshot first');
            const s: C.Source | undefined =
              kind === 'text' ? { kind, body: slice?.body ?? C.entityBody(gm) } : source(kind, fieldId);
            if (!s || (s.kind === 'text' && !s.body.length)) throw Error('Source unavailable');
            if (prior && ((await C.sourceHash(s)) === prior.sourceHash || records.get(prior.snippetId) !== prior))
              throw Error('Reload reveals');
            slice?.check();
            await C.share(gm, known, user, id, s);
          } catch (e) {
            failed.push(user);
            errors.push((member?.username ?? user) + ' — ' + String(e));
          }
        }
        if (!prior) choose(failed);
        setMessage(errors.join(' · ') || 'Shared');
      } finally {
        setBusy(false);
      }
    });
  }
  return (
    <section className="private-section">
      <strong>{prep ? 'Prep' : 'GM only'}</strong>
      <RichBody
        ctx={ctx}
        label={prep ? 'Prep' : 'GM only'}
        id={id}
        fragment={C.entityBody(gm)}
        writable={() => can()}
        onEditor={setEditor}
      />
      {published && can() && (
        <button
          onClick={() =>
            run(() => {
              if (!editor || !can() || !C.getEntry(world.index, id)) return;
              const s = selection(editor);
              s.check();
              C.publishText(C.entityBody(doc), s.body, s.cut);
            })
          }
        >
          Reveal selection to everyone
        </button>
      )}
      {sync && can() && (
        <fieldset disabled={busy}>
          <legend>Reveal to players</legend>
          {players.map((m) => (
            <label key={m.userId}>
              <input
                type="checkbox"
                checked={chosen.includes(m.userId)}
                onChange={(e) =>
                  choose(e.target.checked ? [...chosen, m.userId] : chosen.filter((x) => x !== m.userId))
                }
              />
              {m.username}
            </label>
          ))}
          {!!chosen.length && (
            <div>
              {!published && <button onClick={() => send('entity')}>Share entity snapshot</button>}
              {chosen.every(
                (user) => published || grants.some((r) => r.kind === 'entity' && r.userId === user),
              ) && (
                <>
                  <button onClick={() => send('text', undefined, true)}>Share selection</button>
                  <button onClick={() => send('text')}>Share GM section</button>
                  {fields
                    .filter((f) => gm.getMap('fields').has(f.id))
                    .map((f) => (
                      <button key={f.id} onClick={() => send('field', f.id)}>
                        Share {f.label}
                      </button>
                    ))}
                </>
              )}
            </div>
          )}
          <p role="status">{message}</p>
          {!!grants.length && <strong>Revealed to</strong>}
          {grants.map((r) => (
            <div key={r.snippetId}>
              {ctx.members.find((m) => m.userId === r.userId)?.username ?? r.userId} · {r.kind}{' '}
              {fields.find((f) => f.id === r.fieldId)?.label} · {new Date(r.at).toLocaleString()}
              {changed.includes(r.snippetId) && (
                <button onClick={() => send(r.kind, r.fieldId, false, r)}>Update reveal</button>
              )}
              <button
                onClick={() =>
                  run(async () => {
                    if (!confirm('The recipient may have copied this. Remove reveal?')) return;
                    const k = await world.named('known/' + r.userId);
                    if (writable()) C.unshare(gm, k, r.userId, r.snippetId);
                  })
                }
              >
                Remove
              </button>
            </div>
          ))}
        </fieldset>
      )}
    </section>
  );
}
