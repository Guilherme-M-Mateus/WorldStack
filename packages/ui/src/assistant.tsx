// packages/ui/src/assistant.tsx
import { useEffect, useRef, useState } from 'react';
import * as C from '@worldstack/core';
import {
  applyProposal, dropProposal, handleMcp, listProposals, loadSettings, previewProposal, providerChat, runAgent,
  createRequest, recentGenerated, saveProposal, storeSettings, worldPrompt, worldTools, type Card, type Extension, type Message,
  type Preview, type Proposal, type ProviderKind, type ProviderStatus, type Tool,
} from '@worldstack/ai';
import { Icon } from './icon.js';
import type { Context } from './workspace.js';
import { RulesSettings } from './rules.js';
import { CardView, PartySettings, seedsFor, useTable } from './table.js';

type Line = { kind: 'user' | 'assistant' | 'tool' | 'note'; text: string } | { kind: 'card'; card: Card; request: string; text: string };

export function toolsFor(ctx: Context, author: string, onProposal?: () => void): Tool[] {
  const ids = new Set(ctx.entries.map((e) => e.id));
  return worldTools({
    world: ctx.world,
    visible: (e) => ids.has(e.id),
    ...(ctx.can() && {
      propose: {
        author,
        save: async (p: Proposal) => {
          await saveProposal(ctx.world, p);
          onProposal?.();
        },
      },
    }),
  });
}

/** Renders [[Name]] as entity links and [label](rule:id) as citation chips. */
function Rich({ ctx, text, openRule }: { ctx: Context; text: string; openRule?: (id: string) => void }) {
  const out: React.ReactNode[] = [];
  const pattern = /\[\[([^\]]+)\]\]|\[([^\]]+)\]\(rule:([a-z0-9_-]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    out.push(text.slice(last, m.index));
    if (m[1]) {
      const target = ctx.entries.find((e) => e.name === m[1]);
      out.push(target ? <button key={m.index} className="link" onClick={() => ctx.visit(target.id)}>{m[1]}</button> : m[1]);
    } else {
      out.push(<button key={m.index} className="cite" title="Show the source" onClick={() => openRule?.(m[3]!)}>{m[2]}</button>);
    }
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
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
    if (tool) run(async () => setSource(await tool.run({ id })));
  };
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const refresh = () => run(async () => setProposals(await listProposals(world)));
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
                  <p key={i} className={l.kind}>{l.kind === 'assistant' ? <Rich ctx={ctx} text={l.text} openRule={openRule} /> : l.text}</p>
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

function Proposals({ ctx, proposals, refresh }: { ctx: Context; proposals: Proposal[]; refresh: () => void }) {
  if (!proposals.length) return <p>No pending proposals.</p>;
  return <>{proposals.map((p) => <ProposalCard key={p.id} ctx={ctx} p={p} refresh={refresh} />)}</>;
}

function ProposalCard({ ctx, p, refresh }: { ctx: Context; p: Proposal; refresh: () => void }) {
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => ctx.run(async () => setPreview(await previewProposal(ctx.world, p))), [p, ctx.revision]);
  return (
    <article className="proposal">
      <h3>{preview?.title ?? '…'}</h3>
      {p.note && <p>{p.note}</p>}
      <small>From {p.author === 'mcp' ? 'an external assistant (MCP)' : 'the assistant'}</small>
      {preview?.stale && <p role="alert">Changed since this was proposed. The diff shows the result of merging with the current version.</p>}
      {preview?.problems.map((x) => <p key={x} role="alert">{x}</p>)}
      <pre>{preview?.diff.filter((l) => l.op !== ' ').map((l, i) => <span key={i} className={l.op === '+' ? 'add' : 'del'}>{l.op} {l.text}{'\n'}</span>)}</pre>
      <div className="row">
        <button
          className="primary"
          disabled={!ctx.can() || !preview || preview.problems.length > 0}
          onClick={() => ctx.run(async () => {
            const problems = await applyProposal(ctx.world, p);
            await dropProposal(ctx.world, p.id);
            refresh();
            if (problems.length) throw new Error('Applied, except: ' + problems.join('; '));
          })}
        >
          Accept
        </button>
        <button onClick={() => ctx.run(async () => { await dropProposal(ctx.world, p.id); refresh(); })}>Reject</button>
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
