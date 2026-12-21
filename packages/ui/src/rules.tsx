// packages/ui/src/rules.tsx
import { useEffect, useState } from 'react';
import type { Db } from '@worldstack/storage';
import {
  attribution, importDocument, listDocuments, openRules, refreshDocuments, removeDocument, rulesPrompt, rulesTools, setEnabled,
  type Extension, type RulesDocument,
} from '@worldstack/ai';
import { editable, openMenu } from './menu.js';
import type { Context } from './workspace.js';

let shared: Promise<Db> | undefined;
/** One connection per window. */
export function rulesDb(ctx: Context): Promise<Db> | undefined {
  if (!ctx.rules) return undefined;
  shared ??= ctx.rules.open().then(openRules);
  return shared;
}
const ON = 'rules.on';
export const rulesOn = () => localStorage.getItem(ON) !== 'false';

/** Rules tools and prompt for the assistant and MCP, or none when switched off. */
export function useRules(ctx: Context): Extension {
  const [ext, setExt] = useState<Extension>({ tools: [], prompt: [rulesPrompt([])] });
  const [version, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((v) => v + 1);
    window.addEventListener('worldstack-rules', on);
    return () => window.removeEventListener('worldstack-rules', on);
  }, []);
  useEffect(() => {
    const db = rulesDb(ctx);
    if (!db || !rulesOn()) return setExt({ tools: [], prompt: [rulesPrompt([])] });
    ctx.run(async () => {
      const d = await db;
      const books = (await listDocuments(d)).filter((b) => b.enabled && b.fetched).map((b) => b.short);
      setExt(books.length ? { tools: rulesTools(d), prompt: [rulesPrompt(books)] } : { tools: [], prompt: [rulesPrompt([])] });
    });
  }, [ctx.rules, version]);
  return ext;
}

export function RulesSettings({ ctx }: { ctx: Context }) {
  const [docs, setDocs] = useState<RulesDocument[]>([]);
  const [busy, setBusy] = useState('');
  const [on, setOn] = useState(rulesOn);
  const db = rulesDb(ctx);
  const changed = () => window.dispatchEvent(new Event('worldstack-rules'));
  const reload = () => db && ctx.run(async () => setDocs(await listDocuments(await db)));
  useEffect(reload, []);
  if (!db || !ctx.rules) return null;
  const fetch = ctx.rules.fetch;
  const use = (d: RulesDocument, on: boolean) => ctx.run(async () => { await setEnabled(await db, d.key, on); reload(); changed(); });
  const missing = docs.filter((d) => !d.fetched);
  const download = (...books: RulesDocument[]) =>
    ctx.run(async () => {
      const failures: string[] = [];
      setBusy('Starting download…');
      try {
        const connection = await db;
        for (const [i, d] of books.entries()) {
          const count = books.length > 1 ? `${i + 1}/${books.length} · ` : '';
          try {
            await importDocument(connection, fetch, d.key, (p) => setBusy(`${count}${d.name}: ${p}`));
            reload();
            changed();
          } catch (error) {
            failures.push(`${d.name}: ${error instanceof Error ? error.message : error}`);
          }
        }
        if (failures.length) throw new Error(failures.join('\n'));
      } finally {
        setBusy('');
      }
    });
  const drop = (d: RulesDocument) => ctx.run(async () => { await removeDocument(await db, d.key); reload(); changed(); });
  return (
    <fieldset className="rules-settings">
      <legend>D&amp;D rules reference (Open5e)</legend>
      <label>
        <input type="checkbox" checked={on} onChange={(e) => { localStorage.setItem(ON, String(e.target.checked)); setOn(e.target.checked); changed(); }} />
        Use the D&amp;D knowledge base
      </label>
      <p>Downloaded once and kept on this computer for every world. Only open-licensed books are available; the Player's Handbook and other WotC books are not.</p>
      <div className="row">
        <button disabled={!!busy} onClick={() => ctx.run(async () => {
          setBusy('Fetching the book list…');
          try { await refreshDocuments(await db, fetch); reload(); } finally { setBusy(''); }
        })}>{docs.length ? 'Refresh book list' : 'Get the book list'}</button>
        {docs.length > 0 && (
          <button disabled={!!busy || !missing.length} onClick={() => download(...missing)}>Download all</button>
        )}
      </div>
      {busy && <p role="status">{busy}</p>}
      {docs.map((d) => (
        <details
          key={d.key}
          onContextMenu={(e) => {
            if (editable(e.target)) return;
            openMenu(e, [
              !busy && !!d.fetched && { label: d.enabled ? 'Stop using' : 'Use this book', icon: d.enabled ? 'close' : 'check', onSelect: () => use(d, !d.enabled) },
              !busy && { label: d.fetched ? 'Update' : 'Download', icon: 'upload', onSelect: () => download(d) },
              !busy && !!d.fetched && 'separator',
              !busy && !!d.fetched && { label: 'Remove download', icon: 'trash', danger: true, onSelect: () => drop(d) },
            ], d.name);
          }}
        >
          <summary>
            <input
              type="checkbox"
              aria-label={'Use ' + d.name}
              checked={d.enabled}
              disabled={!d.fetched}
              onChange={(e) => use(d, e.target.checked)}
            />
            {d.name} <small>{d.gamesystem} · {d.licenses}</small>
            <span className="space" />
            <button disabled={!!busy} onClick={(e) => {
              e.preventDefault();
              download(d);
            }}>{d.fetched ? 'Update' : 'Download'}</button>
            {d.fetched && (
              <button disabled={!!busy} onClick={(e) => {
                e.preventDefault();
                drop(d);
              }}>Remove</button>
            )}
          </summary>
          <small>{attribution(d)}</small>
        </details>
      ))}
    </fieldset>
  );
}
