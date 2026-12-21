// packages/ui/src/assistant.tsx
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as C from '@worldstack/core';
import {
  applyChangeSet, changeSetWriter, countImages, createRequest, MAX_IMAGES, MAX_STEPS, dropChangeSet, handleMcp, listChangeSets, loadSettings, previewChangeSet, providerChat,
  recentGenerated, remainingOps, runAgent, saveChangeSet, setPinPosition, storeSettings, worldPrompt, worldTools, type Card, type ChangeSet, type Extension,
  type ImagePart, type ImagePort, type Message, type Op, type OpPreview, type ProviderKind, type ProviderStatus, type Tool,
} from '@worldstack/ai';
import { editable, openMenu } from './menu.js';
import { Icon } from './icon.js';
import { dropped } from './drag.js';
import { ChatMarkdown } from './markdown.js';
import { PinPreview } from './pin-preview.js';
import { attachment, imagePort, shrink } from './vision.js';
import type { Context } from './workspace.js';
import { RulesSettings } from './rules.js';
import { CardView, PartySettings, seedsFor, useTable } from './table.js';

type Line = { kind: 'user' | 'assistant' | 'note'; text: string; images?: string[] } | { kind: 'tools'; calls: (ReturnType<typeof describe> & { images: string[] })[] } | { kind: 'card'; card: Card; request: string; text: string };
type Pending = { file: File; part: ImagePart; name: string };
const dataUrl = (p: ImagePart) => `data:${p.mediaType};base64,${p.data}`;
const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

// Remembered per provider and model; switched off automatically when the provider rejects images.
const visionKey = (kind: ProviderKind, model: string) => `ai.vision.${kind}.${model}`;
export const canSee = (kind: ProviderKind, model: string) => localStorage.getItem(visionKey(kind, model)) !== 'false';
const setSee = (kind: ProviderKind, model: string, on: boolean) => localStorage.setItem(visionKey(kind, model), String(on));

export function toolsFor(ctx: Context, author: string, onProposal?: () => void,
  extra: { images?: ImagePort | undefined; attachments?: () => { hash: string; name: string }[] } = {}): Tool[] {
  const ids = new Set(ctx.entries.map((e) => e.id));
  return worldTools({
    world: ctx.world, audience:ctx.audience, ...(ctx.now && {day:ctx.now.day}),
    visible: (e) => ids.has(e.id),
    ...(extra.images && { images: extra.images }),
    ...(extra.attachments && { attachments: extra.attachments }),
    ...(ctx.fetchImage && { assets: ctx.fetchImage }),
    // One writer per call of toolsFor: everything proposed during one answer lands in one change set.
    ...(ctx.can() && { propose: { author, writer: changeSetWriter(ctx.world, author, onProposal) } }),
  });
}

function describe(ctx: Context, name: string, input: unknown) {
  const args = (input ?? {}) as Record<string, unknown>;
  const ids = ['id', 'entityId', 'mapId', 'ids', 'entityIds', 'target', 'entity', 'map']
    .flatMap((key) => args[key] ?? []).filter((id): id is string => typeof id === 'string');
  const entries = ids.map((id) => ctx.entries.find((e) => e.id === id));
  const target = entries.map((e) => e?.name || 'an entity').join(', ');
  const [verb = '', ...parts] = name.split('_');
  const noun = parts.join(' ');
  const verbs: Record<string, [string, string, string]> = {
    read: ['Reading', 'Read', 'book'], get: ['Reading', 'Read', 'book'],
    search: ['Searching', 'Searched', 'search'], find: ['Finding', 'Found', 'search'],
    list: ['Listing', 'Listed', 'book'], view: ['Viewing', 'Viewed', 'eye'],
    propose: ['Proposing', 'Proposed', 'edit'], show: ['Preparing', 'Prepared', 'sparkles'],
    rate: ['Rating', 'Rated', 'sparkles'],
  };
  const [active, past, icon] = verbs[verb] ?? ['Checking', 'Checked', 'book'];
  const subject = typeof args.query === 'string' ? `"${args.query}"`
    : verb === 'propose' ? noun + (target ? ' for ' + target : '')
    : name === 'backlinks' ? 'links to ' + (target || 'an entity')
    : name === 'timeline' && target ? 'timeline for ' + target
    : target || noun || name;
  return { phase: `${active} ${subject}…`, text: `${past} ${subject}`, icon, entries };
}

function Activity({ phase }: { phase: string }) {
  const [start] = useState(Date.now);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [start]);
  return <div className="activity"><span aria-hidden="true"><i /><i /><i /></span>{phase}<time aria-hidden="true">{seconds}s</time></div>;
}

export function Assistant({ ctx, close, extend, focusRef, placed }: {
  ctx: Context;
  close: () => void;
  extend?: Extension;
  focusRef?: React.RefObject<HTMLTextAreaElement | null>;
  placed?: (map: C.BattleMap) => void;
}) {
  const { ai, world, run } = ctx;
  const [phase, setPhase] = useState('Thinking…');
  const log = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [status, setStatus] = useState<ProviderStatus | null>();
  const [lines, setLines] = useState<Line[]>([]);
  useLayoutEffect(() => {
    const node = log.current;
    if (!node || away) return;
    const pin = () => { node.scrollTop = node.scrollHeight; };
    pin();
    const resize = new ResizeObserver(pin);
    resize.observe(node);
    resize.observe(node.firstElementChild!);
    return () => resize.disconnect();
  }, [away, status]);
  const [history, setHistory] = useState<Message[]>([]);
  const [busy, setBusy] = useState<AbortController>();
  const [source, setSource] = useState<string>();
  const [zoom, setZoom] = useState<string>();
  const [pending, setPending] = useState<Pending[]>([]);
  const [refused, setRefused] = useState('');
  // Originals of images sent in this conversation, stored as assets so propose_image can use them.
  const attached = useRef<{ hash: string; name: string }[]>([]);
  const convo = useRef<{ id: string; title: string } | undefined>(undefined);
  const port = useMemo(() => imagePort(world, ctx.fetchImage), [world, ctx.fetchImage]);
  async function save(messages: Message[]) {
    const c = convo.current;
    // Local only, so players without edit rights keep their conversations too.
    if (!c || world.access !== 'readwrite') return;
    try { await world.saveConversation(c.id, c.title, messages, attached.current); }
    catch (e) { setLines((l) => [...l, { kind: 'note', text: `Could not save this conversation: ${e instanceof Error ? e.message : e}` }]); }
  }
  function history_menu(e: React.MouseEvent) {
    run(async () => {
      const list = await world.listConversations();
      const when = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      openMenu(e, [
        ...list.map((c) => ({ label: `${c.title} · ${when(c.updated)}`, icon: 'return', disabled: !!busy, onSelect: () => open(c.id, c.title) })),
        list.length ? 'separator' as const : { label: 'No saved conversations', disabled: true, onSelect() {} },
        ...list.map((c) => ({ label: `Delete “${c.title}”`, icon: 'trash', danger: true, onSelect: () => run(async () => {
          await world.deleteConversation(c.id);
          if (convo.current?.id === c.id) convo.current = undefined;
        }) })),
      ], 'Previous conversations');
    });
  }
  function open(id: string, title: string) {
    if (busy) return;
    run(async () => {
      const saved = await world.loadConversation(id);
      if (!saved) { setLines((l) => [...l, { kind: 'note', text: 'That conversation could not be opened.' }]); return; }
      const messages = saved.messages as Message[];
      reset();
      convo.current = { id, title };
      attached.current = saved.attachments as typeof attached.current;
      setHistory(messages);
      setLines(messages.flatMap((m): Line[] => {
        const text = m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
        if (m.role === 'user') {
          const images = m.parts.flatMap((p) => (p.type === 'image' ? [dataUrl(p)] : []));
          return text || images.length ? [{ kind: 'user', text, images }] : [];
        }
        const calls = m.parts.flatMap((p) => (p.type === 'tool_call' ? [{ ...describe(ctx, p.name, p.input), images: [] }] : []));
        return [...(text ? [{ kind: 'assistant' as const, text }] : []), ...(calls.length ? [{ kind: 'tools' as const, calls }] : [])];
      }));
    });
  }
  function attach(files: File[]) {
    if (!files.length) return;
    setRefused('');
    run(async () => {
      const added: Pending[] = [];
      try {
        for (const file of files) {
          if (pending.length + added.length >= 4) throw new Error('At most 4 images per message.');
          if (countImages(history) + pending.length + added.length >= MAX_IMAGES)
            throw new Error(`This conversation already has ${MAX_IMAGES} images. Start a new conversation to add more.`);
          const { name, ...part } = await attachment(file);
          added.push({ file, part, name });
        }
      } catch (e) {
        setRefused(e instanceof Error ? e.message : String(e));
      } finally {
        if (added.length) setPending((was) => [...was, ...added]);
      }
    });
  }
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
  const reload = async () => setProposals(await listChangeSets(world));
  const refresh = () => run(reload);
  useEffect(() => {
    if (ai) run(async () => setStatus(await ai.status()));
    refresh();
  }, [ai, world]);

  // A run that hit the step limit; Continue resumes it with the same tools, so its proposals stay in one change set.
  const [paused, setPaused] = useState<{ mode: 'ask' | 'create'; tools: Tool[] }>();
  function send(text: string, mode: 'ask' | 'create' = 'ask', resume?: Tool[]) {
    const images = resume ? [] : pending;
    if (!ai || !status || busy || (!resume && !text.trim() && !images.length)) return;
    setPaused(undefined);
    const settings = loadSettings(status.kind);
    const abort = new AbortController();
    setPhase('Thinking…');
    setBusy(abort);
    setPending([]);
    setRefused('');
    const task = mode === 'create' ? 'creative' : 'precise';
    const model = settings[task];
    const vision = canSee(status.kind, model);
    if (!resume) setLines((l) => [...l, { kind: 'user', text, images: images.map((p) => dataUrl(p.part)) }]);
    const append = (t: string) => {
      setPhase('Writing…');
      setLines((l) => {
        const last = l.at(-1);
        return last?.kind === 'assistant' ? [...l.slice(0, -1), { ...last, text: last.text + t }] : [...l, { kind: 'assistant', text: t }];
      });
    };
    const meta = C.getWorldMeta(world.index);
    run(async () => {
      try {
        let messages = history;
        if (!resume) {
          lastRequest.current = text;
          convo.current ??= { id: crypto.randomUUID(), title: text.trim().slice(0, 60) || 'Image' };
          // Create mode adds code-drawn seeds and recent results to the user turn, so the system prompt stays cacheable.
          const content = mode === 'create' ? createRequest(text, seedsFor(ctx), await recentGenerated(world)) : text;
          if (ctx.can())
            for (const p of images)
              attached.current.push({ hash: await world.putAsset(new Uint8Array(await p.file.arrayBuffer()), EXTENSIONS[p.file.type] ?? 'png'), name: p.name });
          messages = [...history, { role: 'user', parts: [{ type: 'text', text: content }, ...images.map((p) => p.part)] }];
        }
        const tools = resume ?? [...toolsFor(ctx, 'chat', refresh, { images: port, attachments: () => attached.current }), ...all.tools];
        const result = await runAgent({
          chat: providerChat(ai, status.kind),
          system: worldPrompt({
            world: meta.name,
            ...(ctx.now && { date: C.mirrorContext(world.index).dateText(ctx.now) }),
            canPropose: ctx.can(),
            vision,
            extra: all.prompt,
          }),
          // A model that cannot see images does not get the view tools.
          tools: tools.filter((t) => vision || !t.name.startsWith('view_')).map((tool): Tool => ({
            ...tool,
            run(input, signal) {
              setPhase(describe(ctx, tool.name, input).phase);
              return tool.run(input, signal);
            },
          })),
          messages,
          model,
          vision,
          shrink,
          onVisionRejected: () => {
            setSee(status.kind, model, false);
            setLines((l) => [...l, { kind: 'note', text: "This model can't read images, so it got a text note instead. If that's wrong, switch Can see images back on in Assistant settings." }]);
          },
          task,
          maxTokens: settings.maxTokens,
          signal: abort.signal,
          onText: append,
          onTool: (call, r) => {
            setPhase('Thinking…');
            const info = describe(ctx, call.name, call.input);
            const chip = { ...info, text: (r.isError ? '⚠ ' : '') + info.text, images: r.images?.map(dataUrl) ?? [] };
            setLines((l) => {
              const last = l.at(-1);
              return last?.kind === 'tools'
                ? [...l.slice(0, -1), { kind: 'tools', calls: [...last.calls, chip] }]
                : [...l, { kind: 'tools', calls: [chip] }];
            });
          },
        });
        setHistory(result.messages);
        await save(result.messages);
        if (result.stop === 'steps') setPaused({ mode, tools });
        const why = { length: 'The answer was cut off at the output limit.', refusal: 'The model declined this request.', steps: `Paused after ${MAX_STEPS} steps. Continue to let it finish, or ask something else.`, end: '' }[result.stop];
        if (why) setLines((l) => [...l, { kind: 'note', text: why }]);
      } catch (e) {
        setLines((l) => [...l, { kind: 'note', text: abort.signal.aborted ? 'Stopped.' : String(e instanceof Error ? e.message : e) }]);
      } finally {
        setBusy(undefined);
      }
    });
  }

  function reset() {
    setLines([]);
    setHistory([]);
    setPending([]);
    setRefused('');
    setPaused(undefined);
    setAway(false);
    attached.current = [];
    convo.current = undefined;
  }
  const first = ctx.entries[0];
  return (
    <section className="assistant" aria-label="Assistant">
      <div className="row assistant-head">
        <Icon name="sparkles" /><strong>Assistant</strong>
        <span className="space" />
        <button title="Previous conversations" disabled={!!busy} onClick={history_menu}><Icon name="return" /></button>
        <button title="New conversation" disabled={!!busy} onClick={reset}><Icon name="plus" /></button>
        <button title="Close assistant" onClick={close}><Icon name="close" /></button>
      </div>
      <div className="conversation">
        <div className="log" role="log" aria-live="polite" ref={log}
          onScroll={({ currentTarget: el }) => setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 48)}
          onContextMenu={(e) => {
            if (!editable(e.target)) openMenu(e, [{ label: 'New conversation', icon: 'plus', disabled: !!busy, onSelect: reset }]);
          }}>
          <div className="messages">
            {!ai ? <p>The assistant is available in the desktop app.</p>
              : !status ? <p>Set up a provider under <b>Settings → Assistant</b>.</p>
              : !lines.length && !busy && (
                <div className="suggestions">
                  <Icon name="sparkles" />
                  <h3>What shall we explore?</h3>
                  <button onClick={() => send('Summarise my world')}><Icon name="book" />Summarise my world</button>
                  <button onClick={() => send(first ? `Tell me about ${first.name}` : 'Where should I start?')}>
                    <Icon name="search" />{first ? `Tell me about ${first.name}` : 'Where should I start?'}
                  </button>
                  <button onClick={() => send('Create a tavern NPC', 'create')}><Icon name="edit" />Create a tavern NPC</button>
                </div>
              )}
            {lines.map((l, i) =>
              l.kind === 'card' ? (
                <CardView
                  key={i}
                  ctx={ctx}
                  card={l.card}
                  placed={(map) => placed?.(map)}
                  reroll={(nudge) => send(`${l.request}\nMake a different one from "${l.card.kind === 'npc' ? l.card.name : l.card.title}".${nudge ? ' ' + nudge : ''}`, 'create')}
                />
              ) : (
                l.kind === 'tools' ? (
                  <div className="tool-row" key={i}>
                    {l.calls.map((call, j) => (
                      <span className="tool" key={j} onContextMenu={(e) => openMenu(e, call.entries.map((entry) => entry && ({
                        label: 'Open ' + entry.name, icon: 'book', onSelect: () => ctx.visit(entry.id),
                      })))}>
                        <Icon name={call.icon} />{call.text}<Thumbs urls={call.images} open={setZoom} />
                      </span>
                    ))}
                  </div>
                ) : (
                  <div key={i} className={l.kind === 'assistant' ? 'answer' : l.kind}
                    data-streaming={!!busy && phase === 'Writing…' && i === lines.length - 1}
                    onContextMenu={(e) => {
                      if (!editable(e.target)) openMenu(e, [{ label: 'Copy text', icon: 'copy', onSelect: () => run(() => navigator.clipboard.writeText(l.text)) }]);
                    }}>
                    {l.kind === 'note' ? l.text : l.text && <ChatMarkdown ctx={ctx} text={l.text} openRule={openRule} />}
                    <Thumbs urls={l.images} open={setZoom} />
                  </div>
                )
              ),
            )}
            {busy && <Activity phase={phase} />}
            {paused && !busy && <button className="continue" onClick={() => send('', paused.mode, paused.tools)}>Continue</button>}
          </div>
        </div>
        {away && <button className="jump" onClick={() => {
          const node = log.current!;
          node.scrollTo({ top: node.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        }}><Icon name="down" />Jump to latest</button>}
      </div>
      {proposals[0] && <Proposal key={proposals[0].id} ctx={ctx} set={proposals[0]} count={proposals.length}
        busy={!!busy} refresh={reload} finish={(text) => setLines((l) => [...l, { kind: 'note', text }])} />}
      {ai && status && (
        <>
          {(pending.length > 0 || refused) && (
            <div className="attachments">
              {pending.map((p, i) => (
                <span key={i} className="thumb">
                  <img src={dataUrl(p.part)} alt={p.name} />
                  <button type="button" title={'Remove ' + p.name} onClick={() => setPending((was) => was.filter((x) => x !== p))}><Icon name="close" /></button>
                </span>
              ))}
              {refused && <p role="alert">{refused}</p>}
            </div>
          )}
          <form
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              // A dragged entity drops its name into the question; files attach as images.
              const entity = ctx.entries.find((x) => x.id === dropped(e));
              if (entity) {
                const box = e.currentTarget.elements.namedItem('ask') as HTMLTextAreaElement;
                box.focus();
                box.setRangeText(entity.name + ' ', box.selectionStart, box.selectionEnd, 'end');
                box.dispatchEvent(new Event('input', { bubbles: true }));
              } else attach([...e.dataTransfer.files]);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              if (busy) return;
              const create = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'create';
              const box = e.currentTarget.elements.namedItem('ask') as HTMLTextAreaElement;
              send(box.value, create ? 'create' : 'ask');
              box.value = '';
              box.style.height = '';
            }}>
            <textarea
              ref={focusRef}
              rows={1}
              onInput={({ currentTarget: box }) => {
                box.style.height = 'auto';
                box.style.height = box.scrollHeight + 'px';
              }}
              name="ask"
              aria-label="Ask the assistant"
              placeholder="Ask about your world…"
              onPaste={(e) => {
                const files = [...e.clipboardData.files];
                if (!files.length) return;
                e.preventDefault();
                attach(files);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const form = e.currentTarget.form;
                  form?.requestSubmit(e.ctrlKey || e.metaKey ? form.querySelector<HTMLButtonElement>('button[value=create]') : undefined);
                }
              }}
            />
            <label className="attach" title="Attach images">
              <Icon name="plus" />
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif"
                aria-label="Attach images"
                onChange={(e) => {
                  attach([...(e.target.files ?? [])]);
                  e.target.value = '';
                }}
              />
            </label>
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
      )}
      {zoom && (
        <div className="source" role="dialog" aria-label="Image">
          <button title="Close image" onClick={() => setZoom(undefined)}><Icon name="close" /></button>
          <img src={zoom} alt="" />
        </div>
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

/** Images sent to or seen by the model; click to open larger. */
function Thumbs({ urls, open }: { urls?: string[] | undefined; open: (url: string) => void }) {
  if (!urls?.length) return null;
  return (
    <span className="thumbs">
      {urls.map((url, i) => (
        <button key={i} type="button" title="Show the image" onClick={() => open(url)}><img src={url} alt="" /></button>
      ))}
    </span>
  );
}

const NOUNS: Record<Op['kind'], [string, string]> = {
  edit: ['edit', 'edits'], entity: ['new entity', 'new entities'], type: ['new type', 'new types'], fields: ['field change', 'field changes'],
  page: ['page change', 'page changes'], rename: ['rename', 'renames'], trash: ['move to trash', 'moves to trash'],
  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'], pins: ['pin', 'pins'], image: ['image', 'images'], map: ['map change', 'map changes'],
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
  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' || op.kind === 'pins' || op.kind === 'map' || op.kind === 'image' ? ctx.can(entityId) : ctx.can();
}

function Proposal({ ctx, set, count, busy, refresh, finish }: {
  ctx: Context; set: ChangeSet; count: number; busy: boolean; refresh: () => Promise<void>; finish: (text: string) => void;
}) {
  const [previews, setPreviews] = useState<OpPreview[]>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    setPreviews(undefined);
    ctx.run(async () => {
      const result = await previewChangeSet(ctx.world, set);
      if (current) setPreviews(result);
    });
    return () => { current = false; };
  }, [set, ctx.revision]);
  const decide = (accept: boolean) => ctx.run(async () => {
    setSaving(true);
    try {
      if (accept) {
        const results = await applyChangeSet(ctx.world, set, set.ops.map((op) => op.id), (op, id) => allowed(ctx, op, id));
        const rest = remainingOps(set, results);
        if (rest.length) await saveChangeSet(ctx.world, { ...set, ops: rest });
        else await dropChangeSet(ctx.world, set.id);
        const applied = set.ops.filter((op) => results.some((r) => r.op === op.id && r.status === 'applied'));
        const failures = results.filter((r) => r.status !== 'applied').map((r) =>
          `${previews?.[set.ops.findIndex((op) => op.id === r.op)]?.title ?? 'Change'}: ${r.message}`);
        finish([applied.length ? 'Accepted: ' + summary(applied) : 'No changes applied.', ...failures].join('\n'));
      } else await dropChangeSet(ctx.world, set.id);
      await refresh();
    } finally {
      setSaving(false);
    }
  });
  const warnings = previews?.flatMap((p) => [...(p.stale ? ['Changed since proposed'] : []), ...p.problems]).join(' · ');
  return (
    <article className="proposal">
      <div className="proposal-body">
        {count > 1 && <small>1 of {count}</small>}
        <h3>{summary(set.ops)}</h3>
        {set.author === 'mcp' && <small>From an external assistant (MCP)</small>}
        {set.note && <p>{set.note}</p>}
        <ul>{set.ops.slice(0, 4).map((op, i) => <li key={op.id}>{previews?.[i]?.title ?? '…'}</li>)}</ul>
        {set.ops.length > 4 && <small>+{set.ops.length - 4} more</small>}
        {warnings && <p role="alert" title={warnings}>{warnings}</p>}
        <details>
          <summary>Details</summary>
          <ul className="ops">
            {set.ops.map((op, i) => {
              const p = previews?.[i];
              return (
                <li key={op.id}>
                  <strong>{p?.title}</strong>
                  {p?.stale && <p role="alert">Changed since this was proposed. The diff shows the result of merging with the current version.</p>}
                  {p?.problems.map((x) => <p key={x} role="alert">{x}</p>)}
                  {p?.map && (
                    <>
                      <PinPreview
                        ctx={ctx}
                        map={p.map}
                        move={!busy && !saving && op.kind === 'pins' && ctx.can(op.mapId) ? (pin, x, y) => ctx.run(async () => {
                          await saveChangeSet(ctx.world, setPinPosition(set, op.id, pin, x, y));
                          await refresh();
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
        </details>
      </div>
      <div className="row">
        <button className="primary" disabled={busy || saving || !ctx.can() || !previews} onClick={() => decide(true)}>Accept</button>
        <button disabled={busy || saving} onClick={() => decide(false)}>Deny</button>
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
          setSee(kind, String(f.get('creative')), f.get('seeCreative') === 'on');
          setSee(kind, String(f.get('precise')), f.get('seePrecise') === 'on');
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
        <label><input type="checkbox" name="seeCreative" defaultChecked={canSee(kind, settings.creative)} /> This model can see images</label>
        <label>Model for questions and rules <input name="precise" required defaultValue={settings.precise} /></label>
        <label><input type="checkbox" name="seePrecise" defaultChecked={canSee(kind, settings.precise)} /> This model can see images</label>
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
    if (ctx.preview || !mcp || !config.on) return;
    let stop: (() => Promise<void>) | undefined;
    let cancelled = false;
    ctx.run(async () => {
      const s = await mcp.start(config.port, config.token, (body) =>
        handleMcp(body, [...toolsFor(live.current, 'mcp', undefined, { images: imagePort(live.current.world, live.current.fetchImage) }), ...(ext.current?.tools ?? [])], { name: 'WorldStack', version: '0.1.0' }));
      if (cancelled) await s();
      else stop = s;
    });
    return () => {
      cancelled = true;
      void stop?.();
    };
  }, [ctx.world, ctx.mcp, version]);
}
