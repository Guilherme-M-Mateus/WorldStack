// packages/ui/src/assistant.tsx
import { useEffect, useRef, useState } from 'react';
import * as C from '@worldstack/core';
import {
  applyChangeSet, changeSetWriter, createRequest, dropChangeSet, handleMcp, listChangeSets, loadSettings, previewChangeSet, providerChat,
  recentGenerated, remainingOps, runAgent, saveChangeSet, setPinPosition, storeSettings, worldPrompt, worldTools, type Card, type ChangeSet, type Extension,
  type Message, type Op, type OpPreview, type OpResult, type ProviderKind, type ProviderStatus, type Tool,
} from '@worldstack/ai';
import { Icon } from './icon.js';
import { ChatMarkdown } from './markdown.js';
import { PinPreview } from './pin-preview.js';
import type { Context } from './workspace.js';
import { RulesSettings } from './rules.js';
import { CardView, PartySettings, seedsFor, useTable } from './table.js';

type Line = { kind: 'user' | 'assistant' | 'tool' | 'note'; text: string } | { kind: 'card'; card: Card; request: string; text: string };

export function toolsFor(ctx: Context, author: string, onProposal?: () => void): Tool[] {
  const ids = new Set(ctx.entries.map((e) => e.id));
  return worldTools({
    world: ctx.world,
    visible: (e) => ids.has(e.id),
    // One writer per call of toolsFor: everything proposed during one answer lands in one change set.
    ...(ctx.can() && { propose: { author, writer: changeSetWriter(ctx.world, author, onProposal) } }),
  });
}

const describe = (name: string, input: unknown) => {
  const i = (input ?? {}) as Record<string, unknown>;
  return `${name.replace(/_/g, ' ')}${i.query ? ': ' + String(i.query) : i.id ? ': ' + String(i.id) : ''}`;
};

export function Assistant({ ctx, close, extend, focusRef, placed }: {
  ctx: Context;
  close: () => void;
  extend?: Extension;
  focusRef?: React.RefObject<HTMLTextAreaElement | null>;
  placed?: (map: C.BattleMap) => void;
}) {
  const { ai, world, run } = ctx;
  const [tab, setTab] = useState<'Chat' | 'Proposals'>('Chat');
  const [status, setStatus] = useState<ProviderStatus | null>();
  const [lines, setLines] = useState<Line[]>([]);
  const [history, setHistory] = useState<Message[]>([]);
  const [busy, setBusy] = useState<AbortController>();
  const [source, setSource] = useState<string>();
  const lastRequest = useRef('');
  const table = useTable(ctx, (card) => setLines((l) => [...l, { kind: 'card', card, request: lastRequest.current, text: '' }]));
  const all: Extension = { tools: [...(extend?.tools ?? []), ...table.tools], prompt: [...(extend?.prompt ?? []), ...table.prompt] };
  // Reads the text with the same tool the model used, so the GM sees exactly what the model saw.
  const openRule = (id: string) => {
    const tool = all.tools.find((t) => t.name === 'get_rule');
    if (tool) run(async () => {
      const out = await tool.run({ id });
      setSource(typeof out === 'string' ? out : out.text);
    });
  };
  const [proposals, setProposals] = useState<ChangeSet[]>([]);
  const refresh = () => run(async () => setProposals(await listChangeSets(world)));
  useEffect(() => {
    if (ai) run(async () => setStatus(await ai.status()));
    refresh();
  }, [ai, world]);

  function send(text: string, mode: 'ask' | 'create' = 'ask') {
    if (!ai || !status || busy || !text.trim()) return;
    const settings = loadSettings(status.kind);
    const abort = new AbortController();
    setBusy(abort);
    const task = mode === 'create' ? 'creative' : 'precise';
    setLines((l) => [...l, { kind: 'user', text }, { kind: 'assistant', text: '' }]);
    const append = (t: string) => setLines((l) => {
      const last = l[l.length - 1]!;
      return last.kind === 'assistant' ? [...l.slice(0, -1), { ...last, text: last.text + t }] : [...l, { kind: 'assistant', text: t }];
    });
    const meta = C.getWorldMeta(world.index);
    run(async () => {
      try {
        lastRequest.current = text;
        // Create mode adds code-drawn seeds and recent results to the user turn, so the system prompt stays cacheable.
        const content = mode === 'create' ? createRequest(text, seedsFor(ctx), await recentGenerated(world)) : text;
        const messages: Message[] = [...history, { role: 'user', parts: [{ type: 'text', text: content }] }];
        const result = await runAgent({
          chat: providerChat(ai, status.kind),
          system: worldPrompt({
            world: meta.name,
            ...(ctx.now && { date: C.mirrorContext(world.index).dateText(ctx.now) }),
            canPropose: ctx.can(),
            extra: all.prompt,
          }),
          tools: [...toolsFor(ctx, 'chat', refresh), ...all.tools],
          messages,
          model: settings[task],
          task,
          maxTokens: settings.maxTokens,
          signal: abort.signal,
          onText: append,
          onTool: (call, r) => setLines((l) => [...l, { kind: 'tool', text: (r.isError ? '⚠ ' : '') + describe(call.name, call.input) }, { kind: 'assistant', text: '' }]),
        });
        setHistory(result.messages);
        const why = { length: 'The answer was cut off at the output limit.', refusal: 'The model declined this request.', steps: 'Stopped after too many steps. Ask again more narrowly.', end: '' }[result.stop];
        if (why) setLines((l) => [...l, { kind: 'note', text: why }]);
      } catch (e) {
        setLines((l) => [...l, { kind: 'note', text: abort.signal.aborted ? 'Stopped.' : String(e instanceof Error ? e.message : e) }]);
      } finally {
        setBusy(undefined);
      }
    });
  }

  return (
    <section className="assistant floating" aria-label="Assistant">
      <div className="row">
        {(['Chat', 'Proposals'] as const).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}{t === 'Proposals' && proposals.length ? ` · ${proposals.length}` : ''}
          </button>
        ))}
        <span className="space" />
        <button title="New conversation" disabled={!!busy} onClick={() => { setLines([]); setHistory([]); }}>New</button>
        <button title="Close assistant" onClick={close}><Icon name="close" /></button>
      </div>
      {tab === 'Chat' ? (
        !ai ? (
          <p>The assistant is available in the desktop app.</p>
        ) : !status ? (
          <p>Set up a provider under <b>Settings → Assistant</b>.</p>
        ) : (
          <>
            <div className="log" role="log" aria-live="polite">
              {lines.filter((l) => l.kind === 'card' || l.text).map((l, i) =>
                l.kind === 'card' ? (
                  <CardView
                    key={i}
                    ctx={ctx}
                    card={l.card}
                    placed={(map) => placed?.(map)}
                    reroll={(nudge) => send(`${l.request}\nMake a different one from "${l.card.kind === 'npc' ? l.card.name : l.card.title}".${nudge ? ' ' + nudge : ''}`, 'create')}
                  />
                ) : (
                  l.kind === 'assistant' || l.kind === 'user' ? (
                    <div key={i} className={l.kind}><ChatMarkdown ctx={ctx} text={l.text} openRule={openRule} /></div>
                  ) : (
                    <p key={i} className={l.kind}>{l.text}</p>
                  )
                ),
              )}
            </div>
            <form onSubmit={(e) => {
              e.preventDefault();
              const create = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'create';
              const box = e.currentTarget.elements.namedItem('ask') as HTMLTextAreaElement;
              send(box.value, create ? 'create' : 'ask');
              box.value = '';
            }}>
              <textarea
                ref={focusRef}
                name="ask"
                aria-label="Ask the assistant"
                placeholder="Ask about your world…"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    const form = e.currentTarget.form;
                    form?.requestSubmit(e.ctrlKey || e.metaKey ? form.querySelector<HTMLButtonElement>('button[value=create]') : undefined);
                  }
                }}
              />
              {busy ? (
                <button type="button" onClick={() => busy.abort()}>Stop</button>
              ) : (
                <>
                  <button className="primary" value="ask" title="Ask (Enter)">Ask</button>
                  <button value="create" title="Create an encounter, NPC or idea (Ctrl Enter)">Create</button>
                </>
              )}
            </form>
          </>
        )
      ) : (
        <Proposals ctx={ctx} proposals={proposals} refresh={refresh} />
      )}
      {source && (
        <div className="source" role="dialog" aria-label="Rules source">
          <button title="Close source" onClick={() => setSource(undefined)}><Icon name="close" /></button>
          <pre>{source}</pre>
        </div>
      )}
    </section>
  );
}

type Done = OpResult & { title: string };
function Results({ items }: { items: Done[] }) {
  return (
    <ul className="results" aria-label="Results">
      {items.map((r) => <li key={r.op} className={r.status}>{r.title}: {r.status === 'applied' ? 'done' : r.message}</li>)}
    </ul>
  );
}

function Proposals({ ctx, proposals, refresh }: { ctx: Context; proposals: ChangeSet[]; refresh: () => void }) {
  // Results of sets that were accepted completely stay visible until the tab is left.
  const [finished, setFinished] = useState<{ id: string; title: string; items: Done[] }[]>([]);
  return (
    <>
      {finished.filter((f) => !proposals.some((p) => p.id === f.id)).map((f) => (
        <article key={f.id} className="proposal">
          <h3>Accepted: {f.title}</h3>
          <Results items={f.items} />
        </article>
      ))}
      {!proposals.length && <p>No pending proposals.</p>}
      {proposals.map((set) => (
        <ChangeSetCard
          key={set.id}
          ctx={ctx}
          set={set}
          refresh={refresh}
          finish={(items) => setFinished((was) => [...was.filter((f) => f.id !== set.id), { id: set.id, title: summary(set.ops), items }])}
        />
      ))}
    </>
  );
}

const NOUNS: Record<Op['kind'], [string, string]> = {
  edit: ['edit', 'edits'], entity: ['new entity', 'new entities'], type: ['new type', 'new types'], fields: ['field change', 'field changes'],
  page: ['page change', 'page changes'], rename: ['rename', 'renames'], trash: ['move to trash', 'moves to trash'],
  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'], pins: ['pin', 'pins'],
};
function summary(ops: Op[]): string {
  const counts = new Map<Op['kind'], number>();
  // A pins operation counts each pin it adds, moves or removes.
  const size = (op: Op) => (op.kind === 'pins' ? (op.add?.length ?? 0) + (op.move?.length ?? 0) + (op.remove?.length ?? 0) : 1);
  for (const op of ops) counts.set(op.kind, (counts.get(op.kind) ?? 0) + size(op));
  return [...counts].map(([kind, n]) => `${n} ${NOUNS[kind][n === 1 ? 0 : 1]}`).join(', ');
}
/** Page and field edits need the entity's permission; anything that changes the index needs world edit rights. */
function allowed(ctx: Context, op: Op, entityId?: string): boolean {
  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' || op.kind === 'pins' ? ctx.can(entityId) : ctx.can();
}

function ChangeSetCard({ ctx, set, refresh, finish }: { ctx: Context; set: ChangeSet; refresh: () => void; finish: (items: Done[]) => void }) {
  const [previews, setPreviews] = useState<OpPreview[]>();
  const [picked, pick] = useState<Set<string>>(() => new Set(set.ops.map((op) => op.id)));
  const [done, setDone] = useState<Done[]>([]);
  useEffect(() => ctx.run(async () => setPreviews(await previewChangeSet(ctx.world, set))), [set, ctx.revision]);
  const accept = (ids: string[]) => ctx.run(async () => {
    const titles = new Map(set.ops.map((op, i) => [op.id, previews?.[i]?.title ?? op.kind]));
    const results = await applyChangeSet(ctx.world, set, ids, (op, id) => allowed(ctx, op, id));
    const items = results.filter((r) => ids.includes(r.op)).map((r) => ({ ...r, title: titles.get(r.op)! }));
    setDone(items);
    finish(items);
    // Unticked and failed operations stay for another look; the set leaves once nothing is left.
    const rest = remainingOps(set, results);
    if (rest.length) await saveChangeSet(ctx.world, { ...set, ops: rest });
    else await dropChangeSet(ctx.world, set.id);
    pick(new Set());
    refresh();
  });
  const chosen = set.ops.filter((op) => picked.has(op.id)).map((op) => op.id);
  return (
    <article className="proposal">
      <h3>{summary(set.ops)}</h3>
      {set.note && <p>{set.note}</p>}
      <small>From {set.author === 'mcp' ? 'an external assistant (MCP)' : 'the assistant'}</small>
      {done.length > 0 && <Results items={done} />}
      <ul className="ops">
        {set.ops.map((op, i) => {
          const p = previews?.[i];
          return (
            <li key={op.id}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.has(op.id)}
                  onChange={(e) => pick((was) => { const next = new Set(was); if (e.target.checked) next.add(op.id); else next.delete(op.id); return next; })}
                />
                {p?.title ?? '…'}
              </label>
              {p?.stale && <p role="alert">Changed since this was proposed. The diff shows the result of merging with the current version.</p>}
              {p?.problems.map((x) => <p key={x} role="alert">{x}</p>)}
              {p?.map && (
                <>
                  <PinPreview
                    ctx={ctx}
                    map={p.map}
                    move={op.kind === 'pins' && ctx.can(op.mapId) ? (pin, x, y) => ctx.run(async () => {
                      await saveChangeSet(ctx.world, setPinPosition(set, op.id, pin, x, y));
                      refresh();
                    }) : undefined}
                  />
                  {ctx.sync && <small>Pins are visible to players in this synced world.</small>}
                </>
              )}
              {p && p.diff.some((l) => l.op !== ' ') && (
                <pre>{p.diff.filter((l) => l.op !== ' ').map((l, j) => <span key={j} className={l.op === '+' ? 'add' : 'del'}>{l.op} {l.text}{'\n'}</span>)}</pre>
              )}
            </li>
          );
        })}
      </ul>
      <div className="row">
        <button className="primary" disabled={!ctx.can() || !previews || !chosen.length} onClick={() => accept(chosen)}>Accept selected</button>
        <button disabled={!ctx.can() || !previews} onClick={() => accept(set.ops.map((op) => op.id))}>Accept all</button>
        <button onClick={() => ctx.run(async () => { await dropChangeSet(ctx.world, set.id); refresh(); })}>Reject</button>
      </div>
    </article>
  );
}

const DEFAULT_BASE: Record<ProviderKind, string> = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com/v1' };

export function AssistantSettings({ ctx }: { ctx: Context }) {
  const { ai, run } = ctx;
  const [status, setStatus] = useState<ProviderStatus | null>();
  const [kind, setKind] = useState<ProviderKind>('anthropic');
  useEffect(() => {
    if (ai) run(async () => {
      const s = await ai.status();
      setStatus(s);
      if (s) setKind(s.kind);
    });
  }, [ai]);
  if (!ai) return <p>The assistant is available in the desktop app.</p>;
  const settings = loadSettings(kind);
  return (
    <>
      <form
        key={kind + (status?.base ?? '')}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const key = String(f.get('key') ?? '');
          storeSettings(kind, { creative: String(f.get('creative')), precise: String(f.get('precise')), maxTokens: Number(f.get('maxTokens')) });
          run(async () => {
            await ai.configure(kind, String(f.get('base')), key || undefined);
            setStatus(await ai.status());
          });
        }}
      >
        <label>Provider
          <select aria-label="Provider" value={kind} onChange={(e) => setKind(e.target.value as ProviderKind)}>
            <option value="anthropic">Anthropic</option>
            <option value="openai">OpenAI or compatible (Ollama, LM Studio)</option>
          </select>
        </label>
        <label>Endpoint
          <input name="base" required defaultValue={status?.kind === kind ? status.base : DEFAULT_BASE[kind]} />
        </label>
        <small>Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1</small>
        <label>API key
          <input name="key" type="password" autoComplete="off" placeholder={status?.kind === kind && status.hasKey ? 'Saved; leave empty to keep' : 'Not needed for local models'} />
        </label>
        <small>Stored in your system keychain. Changing the provider or endpoint asks for the key again.</small>
        <label>Model for creative work <input name="creative" required defaultValue={settings.creative} /></label>
        <label>Model for questions and rules <input name="precise" required defaultValue={settings.precise} /></label>
        <label>Output limit (tokens) <input name="maxTokens" type="number" min={256} required defaultValue={settings.maxTokens} /></label>
        <button className="primary">Save assistant settings</button>
      </form>
      <PartySettings ctx={ctx} />
      <McpSettings ctx={ctx} />
      <RulesSettings ctx={ctx} />
    </>
  );
}

type McpConfig = { on: boolean; port: number; token: string };
const mcpKey = (worldId: string) => 'mcp.' + worldId;
function mcpConfig(worldId: string): McpConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(mcpKey(worldId)) ?? 'null');
    if (saved?.token) return saved;
  } catch {}
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { on: false, port: 41780, token };
}

function McpSettings({ ctx }: { ctx: Context }) {
  const id = C.getWorldMeta(ctx.world.index).id;
  const [config, setConfig] = useState(() => mcpConfig(id));
  if (!ctx.mcp) return null;
  const save = (next: McpConfig) => {
    localStorage.setItem(mcpKey(id), JSON.stringify(next));
    setConfig(next);
    window.dispatchEvent(new Event('worldstack-mcp'));
  };
  const url = `http://127.0.0.1:${config.port}/mcp`;
  return (
    <fieldset>
      <legend>Use your own AI app (MCP)</legend>
      <label>
        <input type="checkbox" checked={config.on} onChange={(e) => save({ ...config, on: e.target.checked })} />
        Let AI apps on this computer read this world and send proposals
      </label>
      <label>Port <input type="number" min={1024} max={65535} value={config.port} onChange={(e) => save({ ...config, port: e.target.valueAsNumber })} /></label>
      <p>Address: <code>{url}</code></p>
      <p>Token: <code>{config.token}</code></p>
      <p>Claude Code: <code>{`claude mcp add --transport http worldstack ${url} --header "Authorization: Bearer ${config.token}"`}</code></p>
      <button onClick={() => save({ ...config, token: mcpConfig('').token })}>New token</button>
    </fieldset>
  );
}

/** Runs the MCP server while this world is open and MCP is on for it. */
export function useMcp(ctx: Context, extend?: Extension) {
  const live = useRef(ctx);
  live.current = ctx;
  const ext = useRef(extend);
  ext.current = extend;
  const [version, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((v) => v + 1);
    window.addEventListener('worldstack-mcp', on);
    return () => window.removeEventListener('worldstack-mcp', on);
  }, []);
  useEffect(() => {
    const { mcp, world } = ctx;
    const config = mcpConfig(C.getWorldMeta(world.index).id);
    if (!mcp || !config.on) return;
    let stop: (() => Promise<void>) | undefined;
    let cancelled = false;
    ctx.run(async () => {
      const s = await mcp.start(config.port, config.token, (body) =>
        handleMcp(body, [...toolsFor(live.current, 'mcp'), ...(ext.current?.tools ?? [])], { name: 'WorldStack', version: '0.1.0' }));
      if (cancelled) await s();
      else stop = s;
    });
    return () => {
      cancelled = true;
      void stop?.();
    };
  }, [ctx.world, ctx.mcp, version]);
}
