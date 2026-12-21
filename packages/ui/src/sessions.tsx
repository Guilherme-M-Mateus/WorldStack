import { useEffect, useReducer, useRef, useState } from 'react';
import * as C from '@worldstack/core';
import type * as Y from 'yjs';
import { RichBody } from './body.js';
import { editable, openMenu } from './menu.js';
import type { Context } from './workspace.js';

const today = () => {
  const n = new Date();
  return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

export function Sessions({ ctx }: { ctx: Context }) {
  const { world, run, can } = ctx;
  const writable = can();
  const [date, setDate] = useState(today);
  useEffect(() => {
    if (writable) run(() => C.ensureSessionType(world.index));
  }, [writable]);
  const list = ctx.entries
    .filter((e) => e.typeId === C.SESSION_TYPE)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const create = () =>
    run(async () => {
      if (!can()) return;
      const t = C.ensureSessionType(world.index);
      const { docs, failed } = await world.entityDocsOfType(t.id);
      if (failed.length) throw Error('Cannot number sessions until all sessions load');
      const d = await world.createTableEntity(t.id, 'Session ' + C.nextNumber(docs, t));
      C.setField(world.index, d, t.fields.find((f) => f.label === 'Real date')!.id, date);
      ctx.visit(C.entityMeta(d).id);
    });
  return (
    <section
      className="table-pane"
      aria-label="Sessions"
      onContextMenu={(e) => {
        if (editable(e.target) || (e.target instanceof Element && e.target.closest('[data-entity]'))) return;
        openMenu(e, [writable && { label: 'New session', icon: 'plus', hint: date, onSelect: create }], 'Sessions');
      }}
    >
      <h1>Sessions</h1>
      {writable && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <label>
            Real date <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <button className="primary">New session</button>
        </form>
      )}
      {list.map((e) => (
        <button key={e.id} data-entity={e.id} draggable onClick={() => ctx.visit(e.id)}>
          {e.name}
        </button>
      ))}
      {!list.length && <p>No sessions yet</p>}
    </section>
  );
}

export function Journal({ ctx }: { ctx: Context }) {
  const { world, sync, preview } = ctx;
  const [doc, setDoc] = useState<Y.Doc>();
  useEffect(() => {
    ctx.run(async () => setDoc(await world.named('journal')));
  }, [world]);
  const writable = () =>
    !preview && world.health.ok && world.access === 'readwrite' && (!sync || sync.canWrite('journal'));
  return (
    <section className="table-pane" aria-label="Journal">
      <h1>Journal</h1>
      {doc ? (
        <RichBody ctx={ctx} fragment={C.entityBody(doc)} label="Journal" writable={writable} />
      ) : (
        <p>Opening…</p>
      )}
    </section>
  );
}

/** Loads a session's public and GM documents for a Run tab. */
export function RunPane({ ctx, id, exit }: { ctx: Context; id: string; exit: () => void }) {
  const [docs, setDocs] = useState<{ doc: Y.Doc; gm: Y.Doc }>();
  useEffect(() => {
    ctx.run(async () => setDocs({ doc: await ctx.view.doc(id), gm: await ctx.world.named('entity/' + id + '/gm') }));
  }, [id]);
  return docs ? <RunSession ctx={ctx} {...docs} exit={exit} /> : <p>Opening…</p>;
}

export function RunSession({ ctx, doc, gm, exit }: { ctx: Context; doc: Y.Doc; gm: Y.Doc; exit?: () => void }) {
  const { world, run, can } = ctx;
  const id = C.entityMeta(doc).id;
  const scratch = gm.getXmlFragment('scratch');
  const [, update] = useReducer((x) => x + 1, 0);
  const [quick, setQuick] = useState(false);
  const [npc, setNpc] = useState('');
  const [ending, setEnding] = useState(false);
  const [finished, setFinished] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const writable = () => can(id);
  const cal = C.defaultCalendar(ctx.view.index), campaign = C.campaignDate(ctx.view.index);
  useEffect(() => {
    gm.on('update', update);
    return () => gm.off('update', update);
  }, [gm]);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (!(e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'n')) return;
      e.preventDefault();
      if (!e.repeat && writable()) setQuick(true);
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, []);
  useEffect(() => {
    if (ending) dialog.current?.showModal();
    else dialog.current?.close();
  }, [ending]);
  const types = C.listTypes(ctx.view.index).filter((t) => t.id !== C.MAP_TYPE && t.id !== C.SESSION_TYPE);
  const mentioned = [...new Set([...C.mentions(C.entityBody(gm)), ...C.mentions(scratch)])]
    .flatMap((m) => C.getEntry(ctx.view.index, m) ?? []);
  function finish() {
    run(async () => {
      if (!writable() || busy || finished) return;
      setBusy(true);
      try {
        await world.finishSession(id);
        setFinished(true);
        const when = C.getFieldValues(doc)[C.getType(ctx.view.index, C.SESSION_TYPE)?.fields.find((f) => f.label === 'In-world date')?.id ?? ''];
        if (cal && C.isWorldDate(when)) setText(C.formatDate(cal, when));
      } finally {
        setBusy(false);
      }
    });
  }
  function advance() {
    const date = cal && C.parseDate(cal, text, campaign);
    if (!date) return setProblem('Enter a valid date');
    if (campaign && date.day <= campaign.day) return setProblem('Choose a date after the campaign date');
    if (!ctx.can()) return setProblem('You cannot change the campaign date');
    C.setCampaignDate(world.index, date);
    exit?.();
  }
  return (
    <section
      className="run"
      aria-label="Run session"
      onContextMenu={(e) => {
        if (editable(e.target) || (e.target instanceof Element && e.target.closest('[data-entity]'))) return;
        openMenu(
          e,
          [
            writable() && { label: 'Quick NPC', icon: 'user', hint: 'Ctrl Shift N', onSelect: () => setQuick(true) },
            writable() && { label: 'End session', icon: 'check', onSelect: () => setEnding(true) },
            exit && { label: 'Exit run', icon: 'return', onSelect: exit },
          ],
          'Run session',
        );
      }}
    >
      <div className="row">
        <h2>Run · {C.getEntry(ctx.view.index, id)?.name}</h2>
        <span className="space" />
        <button disabled={!writable()} onClick={() => setQuick(true)} title="Ctrl Shift N">Quick NPC</button>
        <button disabled={!writable()} onClick={() => setEnding(true)}>End session</button>
        <button onClick={exit}>Exit run</button>
      </div>
      <div className="run-columns">
        <div>
          <h3>Prep</h3>
          <RichBody ctx={ctx} fragment={C.entityBody(gm)} label="Prep" id={id} writable={writable} />
        </div>
        <div>
          <h3>Mentions</h3>
          {mentioned.map((e) => (
            <button key={e.id} data-entity={e.id} draggable onClick={() => ctx.visit(e.id, true)}>
              {e.name}
            </button>
          ))}
          {!mentioned.length && <p>No mentions in Prep or Scratch yet</p>}
        </div>
      </div>
      <h3>Scratch</h3>
      <p>Scratch is appended to the public Recap when you end the session. Names you type here become visible to players.</p>
      <RichBody ctx={ctx} fragment={scratch} label="Scratch" id={id} writable={writable} />
      {quick && (
        <form
          aria-label="Quick NPC"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            run(async () => {
              if (!writable()) return;
              const made = await world.createTableEntity(String(f.get('type')), String(f.get('name')));
              C.insertNpc(scratch, C.entityMeta(made).id);
              setNpc(C.entityMeta(made).id);
              setQuick(false);
            });
          }}
        >
          <input required autoFocus name="name" placeholder="NPC name" aria-label="NPC name" />
          <select name="type" aria-label="NPC type" defaultValue={types.find((t) => t.name === 'Character')?.id}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
          <button className="primary">Add NPC</button>
          <button type="button" onClick={() => setQuick(false)}>Cancel</button>
        </form>
      )}
      {npc && (
        <p>
          NPC is secret.{' '}
          <button
            onClick={() => run(async () => { if (writable()) await world.setPublic(npc, true); setNpc(''); })}
          >
            Reveal to everyone
          </button>
        </p>
      )}
      <dialog ref={dialog} onClose={() => (finished ? exit?.() : setEnding(false))} aria-label="End session">
        <h2>End session</h2>
        {!finished ? (
          <>
            <p>Scratch becomes the public Recap now and a journal entry is added. Players will see it immediately.</p>
            <button className="primary" disabled={busy} onClick={finish}>Finish session</button>
            <button disabled={busy} onClick={() => setEnding(false)}>Cancel</button>
          </>
        ) : (
          <>
            <p>Session finished.</p>
            {cal && ctx.can() && (
              <label>
                Advance campaign date to
                <input value={text} onChange={(e) => { setText(e.target.value); setProblem(''); }} />
              </label>
            )}
            {problem && <p role="alert">{problem}</p>}
            {cal && ctx.can() && <button onClick={advance}>Advance campaign date</button>}
            <button onClick={exit}>{cal ? 'Skip' : 'Done'}</button>
          </>
        )}
      </dialog>
    </section>
  );
}
