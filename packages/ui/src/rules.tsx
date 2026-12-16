// packages/ui/src/rules.tsx
import { useEffect, useState } from 'react';
import type { Db } from '@worldstack/storage';
import {
  attribution, importDocument, listDocuments, openRules, refreshDocuments, removeDocument, rulesPrompt, rulesTools, setEnabled,
  type Extension, type RulesDocument,
} from '@worldstack/ai';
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
  return (
    <fieldset className="rules-settings">
      <legend>D&amp;D rules reference (Open5e)</legend>
      <label>
        <input type="checkbox" checked={on} onChange={(e) => { localStorage.setItem(ON, String(e.target.checked)); setOn(e.target.checked); changed(); }} />
        Use the D&amp;D knowledge base
      </label>
      <p>Downloaded once and kept on this computer for every world. Only open-licensed books are available; the Player's Handbook and other WotC books are not.</p>
      <button disabled={!!busy} onClick={() => ctx.run(async () => {
        setBusy('Fetching the book list…');
        try { await refreshDocuments(await db, fetch); reload(); } finally { setBusy(''); }
      })}>{docs.length ? 'Refresh book list' : 'Get the book list'}</button>
      {busy && <p role="status">{busy}</p>}
      {docs.map((d) => (
        <details key={d.key}>
          <summary>
            <input
              type="checkbox"
              aria-label={'Use ' + d.name}
              checked={d.enabled}
              disabled={!d.fetched}
              onChange={(e) => ctx.run(async () => { await setEnabled(await db, d.key, e.target.checked); reload(); changed(); })}
            />
            {d.name} <small>{d.gamesystem} · {d.licenses}</small>
            <span className="space" />
            <button disabled={!!busy} onClick={(e) => {
              e.preventDefault();
              ctx.run(async () => {
                try {
                  await importDocument(await db, fetch, d.key, (p) => setBusy(`${d.name}: ${p}`));
                  reload();
                  changed();
                } finally {
                  setBusy('');
                }
              });
            }}>{d.fetched ? 'Update' : 'Download'}</button>
            {d.fetched && (
              <button disabled={!!busy} onClick={(e) => {
                e.preventDefault();
                ctx.run(async () => { await removeDocument(await db, d.key); reload(); changed(); });
              }}>Remove</button>
            )}
          </summary>
          <small>{attribution(d)}</small>
        </details>
      ))}
    </fieldset>
  );
}
