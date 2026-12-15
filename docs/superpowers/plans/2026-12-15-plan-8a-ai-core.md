# Plan 8a — AI core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A worldbuilding assistant inside WorldStack: bring-your-own provider, world-reading tools, a proposal queue the GM reviews, a chat panel, and a localhost MCP server exposing the same tools.

**Architecture:** A new `packages/ai` holds everything that is not UI or Rust: provider adapters (Anthropic Messages, OpenAI Chat Completions), an SSE parser, a plain tool-calling loop, world tools, proposals and an MCP JSON-RPC handler. The desktop's Rust side only moves bytes: it keeps the API key in the OS keychain, adds it to requests, streams responses back, and relays MCP HTTP requests to the webview. `packages/ui` adds an Assistant panel and its settings.

**Tech Stack:** TypeScript, Yjs, Vitest, React 19, Tauri 2 (Rust: `reqwest`, `keyring`, new `tiny_http`), Playwright.

---

## Decisions (approved 2026-12-15; deviations from the Plan 8 design are marked)

Design: [Plan 8 design](../specs/2026-12-15-plan-8-ai-assistant-design.md).

- **The API key never enters the webview.** `ai_configure` stores `{kind, base, key}` in the keychain; `ai_stream` reads it in Rust and adds the auth header. A key is bound to the endpoint it was entered for: changing the provider or endpoint requires entering the key again, so a compromised page cannot redirect the key elsewhere.
- **Rust picks the request path** (`/v1/messages` or `/chat/completions`) from the stored kind; the webview sends only the JSON body.
- **Anthropic requests** use `anthropic-version: 2026-10-21`, which rejects `temperature`/`top_p`/`top_k`. The adapter never sends them; task classes map to `output_config.effort` (`creative` → `high`, `precise` → `medium`). Default model for both: `claude-opus-5-5`. Opus 5.5 always thinks, so assistant turns are replayed with their exact content blocks (thinking blocks and signatures included); the loop is append-only. Server-side refusal fallbacks are on (`anthropic-beta: server-side-fallback-2026-07-01`, `fallbacks: "default"`). Tools set `eager_input_streaming: true`; tool inputs are validated by each tool. `max_tokens` defaults to 64000 for Anthropic.
- **OpenAI-compatible requests** (OpenAI, Ollama, LM Studio) send `temperature` (1.0 creative, 0.2 precise) and `max_tokens` (default 4096; local servers often reject larger values). Both are settings.
- **Deviation: proposals are stored locally, not in the index doc.** The index doc is readable by players, so AI drafts there would leak spoilers, and the server's `checkIndexDoc` rejects unknown roots. Proposals live in a new local table in `world.sqlite` until Plan 9 adds GM-only documents to local storage; then they can move to the GM index. Co-GMs do not see each other's pending proposals.
- **Proposals reuse the Markdown mirror format.** The AI reads an entity as the same Markdown file Plan 7 writes (`entityToMarkdown`) and proposes a complete revised file. Accepting runs the mirror's three-way merge (`applyEntityFile`) from the proposal's base, so edits made since the proposal are kept, and the preview shows exactly what will change.
- **Only users who can edit the world get the `propose_*` tools.** A player's assistant is read-only. A player's local copy only contains what the server let them sync, so read tools cannot see GM data; tools also hide entries outside the viewing date, the same filter the navigator uses.
- **MCP:** Streamable HTTP on `127.0.0.1:<port>/mcp`, JSON responses only (no SSE), bearer token required, requests carrying an `Origin` header refused (blocks browser pages and DNS rebinding). Off by default, per world. Supported protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05`.
- **Layout version:** Plan 10 took layout v4. This plan adds **v5**. If another plan has landed a v5 first, use the next free number.

## File structure

| File | Responsibility |
|---|---|
| Create `packages/ai/package.json`, `packages/ai/tsconfig.json` | New workspace package |
| Create `packages/ai/src/types.ts` | Messages, parts, tools, ports |
| Create `packages/ai/src/sse.ts` | Server-sent events parser over byte chunks |
| Create `packages/ai/src/anthropic.ts` | Anthropic request body and stream reader |
| Create `packages/ai/src/openai.ts` | OpenAI-compatible request body and stream reader |
| Create `packages/ai/src/agent.ts` | `providerChat`, `runAgent` |
| Create `packages/ai/src/diff.ts` | Line diff for proposal previews |
| Create `packages/ai/src/proposals.ts` | Proposal type, validation, preview, apply, storage helpers |
| Create `packages/ai/src/args.ts` | Tool input checking and JSON-schema helpers |
| Create `packages/ai/src/world-tools.ts` | `search`, `list_types`, `list_entities`, `read_entity`, `timeline`, `propose_*` |
| Create `packages/ai/src/mcp.ts` | MCP JSON-RPC handler |
| Create `packages/ai/src/prompts.ts` | World assistant system prompt |
| Create `packages/ai/src/settings.ts` | Per-app AI settings (models, limits) in `localStorage` |
| Create `packages/ai/src/index.ts` | Exports |
| Create `packages/ai/test/*.test.ts` | Unit tests |
| Modify `packages/storage/src/migrate.ts`, `world-store.ts` | Layout v5 `local` table, `listLocal`/`putLocal`/`deleteLocal` |
| Create `packages/storage/test/local.test.ts` | Local table tests |
| Create `apps/desktop/src-tauri/src/ai.rs`, `mcp.rs`; modify `main.rs`, `Cargo.toml` | Provider bridge, MCP relay |
| Modify `apps/desktop/src/main.tsx` | `ai` and `mcp` ports |
| Modify `packages/ui/src/index.tsx`, `workspace.tsx`, `style.css`, `package.json` | Pass ports, panel toggle, styles |
| Create `packages/ui/src/assistant.tsx` | Assistant panel, proposals, settings, MCP hook |
| Modify `apps/desktop/test/editor.spec.ts` | End-to-end with a fake provider |
| Modify `apps/desktop/README.md`, `docs/HANDOFF.md` | Docs |

---

### Task 1: Package scaffold and types

**Files:**
- Create: `packages/ai/package.json`, `packages/ai/tsconfig.json`, `packages/ai/src/types.ts`, `packages/ai/src/index.ts`

- [ ] **Step 1: Create the package**

```json
{
  "name": "@worldstack/ai",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p . && tsc -p tsconfig.node.json"
  },
  "dependencies": {
    "@worldstack/core": "workspace:*",
    "@worldstack/storage": "workspace:*",
    "yjs": "^13.6.33"
  },
  "devDependencies": {
    "@types/node": "^26.6.12",
    "typescript": "^7.0.2",
    "vitest": "^5.1.2"
  }
}
```

`packages/ai/tsconfig.json` (the sources run in the webview, so no Node types; this mirrors `packages/storage`):

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": [] },
  "include": ["src"]
}
```

`packages/ai/tsconfig.node.json` (tests run in Node):

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": ["node"] },
  "include": ["src", "test"]
}
```

- [ ] **Step 2: Types**

```ts
// packages/ai/src/types.ts
export type ProviderKind = 'anthropic' | 'openai';
export type TaskClass = 'creative' | 'precise';

export type Part =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; content: string; isError: boolean };

export interface Message {
  role: 'user' | 'assistant';
  parts: Part[];
  /** The provider's exact content blocks for an assistant turn (thinking, signatures, fallbacks), replayed unchanged. */
  raw?: { kind: ProviderKind; blocks: unknown[] };
}

export interface ToolSpec {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}
export interface Tool extends ToolSpec {
  /** Returns text for the model. Throw to report an error the model can correct. */
  run(input: unknown, signal?: AbortSignal): Promise<string>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}
export type Stop = 'end' | 'tool' | 'length' | 'refusal';
export interface Turn {
  text: string;
  calls: ToolCall[];
  stop: Stop;
  raw?: Message['raw'];
}

export interface ChatRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  model: string;
  task: TaskClass;
  maxTokens: number;
}
export type Chat = (req: ChatRequest, signal: AbortSignal, onText: (text: string) => void) => Promise<Turn>;

export interface ProviderStatus {
  kind: ProviderKind;
  base: string;
  hasKey: boolean;
}
/** Implemented by the desktop shell (Rust) or by tests. The key never crosses this boundary. */
export interface AiPort {
  status(): Promise<ProviderStatus | null>;
  /** `key` undefined keeps the stored key only if kind and base are unchanged. */
  configure(kind: ProviderKind, base: string, key: string | undefined): Promise<void>;
  /** POSTs `body` to the configured provider and calls `onChunk` with response bytes until the stream ends. */
  stream(body: string, onChunk: (bytes: Uint8Array) => void, signal: AbortSignal): Promise<void>;
}
export interface McpPort {
  /** Serves http://127.0.0.1:<port>/mcp; `handle` gets each JSON-RPC body and returns the reply ('' or null: 202). */
  start(port: number, token: string, handle: (body: string) => Promise<string | null>): Promise<() => Promise<void>>;
}
/** Extra tools and system-prompt sections added by later plans (8b rules, 8c table assistant). */
export interface Extension {
  tools: Tool[];
  prompt: string[];
}
```

```ts
// packages/ai/src/index.ts
export * from './types.js';
```

- [ ] **Step 3: Install and typecheck**

Run: `pnpm install && pnpm --filter @worldstack/ai typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add packages/ai pnpm-lock.yaml
git commit -m "feat(ai): package scaffold and shared types (plan 8a)"
```

---

### Task 2: Server-sent events parser

**Files:**
- Create: `packages/ai/src/sse.ts`
- Test: `packages/ai/test/sse.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/sse.test.ts
import { expect, it } from 'vitest';
import { sseParser, type SseEvent } from '../src/sse.js';

const bytes = (s: string) => new TextEncoder().encode(s);

it('splits events across arbitrary chunk boundaries, including inside UTF-8 characters', () => {
  const events: SseEvent[] = [];
  const feed = sseParser((e) => events.push(e));
  const text = 'event: a\ndata: {"x":"é"}\n\n: comment\ndata: one\ndata: two\n\r\ndata: [DONE]\n\n';
  const all = bytes(text);
  for (let i = 0; i < all.length; i += 3) feed(all.slice(i, i + 3));
  feed(null);
  expect(events).toEqual([
    { event: 'a', data: '{"x":"é"}' },
    { event: 'message', data: 'one\ntwo' },
    { event: 'message', data: '[DONE]' },
  ]);
});

it('flushes a final event without a trailing blank line', () => {
  const events: SseEvent[] = [];
  const feed = sseParser((e) => events.push(e));
  feed(bytes('data: last'));
  feed(null);
  expect(events).toEqual([{ event: 'message', data: 'last' }]);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/sse.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/sse.ts
export interface SseEvent {
  event: string;
  data: string;
}

/** Returns a feeder: call it with each byte chunk, then with null at the end of the stream. */
export function sseParser(onEvent: (e: SseEvent) => void): (chunk: Uint8Array | null) => void {
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let data: string[] = [];
  const dispatch = () => {
    if (data.length) onEvent({ event: event || 'message', data: data.join('\n') });
    event = '';
    data = [];
  };
  const line = (l: string) => {
    if (l === '') return dispatch();
    if (l.startsWith(':')) return;
    const colon = l.indexOf(':');
    const field = colon < 0 ? l : l.slice(0, colon);
    let value = colon < 0 ? '' : l.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };
  return (chunk) => {
    buffer += chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode();
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      line(buffer.slice(0, nl).replace(/\r$/, ''));
      buffer = buffer.slice(nl + 1);
    }
    if (chunk === null) {
      if (buffer) line(buffer.replace(/\r$/, ''));
      buffer = '';
      dispatch();
    }
  };
}
```

Add `export * from './sse.js';` to `src/index.ts`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/sse.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): server-sent events parser"
```

---

### Task 3: Anthropic adapter

**Files:**
- Create: `packages/ai/src/anthropic.ts`
- Test: `packages/ai/test/anthropic.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/anthropic.test.ts
import { expect, it } from 'vitest';
import { anthropic } from '../src/anthropic.js';
import type { ChatRequest } from '../src/types.js';

const request: ChatRequest = {
  system: 'You help.',
  model: 'claude-opus-5-5',
  task: 'precise',
  maxTokens: 64000,
  tools: [{ name: 'search', description: 'Find', schema: { type: 'object', properties: {} } }],
  messages: [
    { role: 'user', parts: [{ type: 'text', text: 'Who rules?' }] },
    {
      role: 'assistant',
      parts: [{ type: 'tool_call', id: 't1', name: 'search', input: { query: 'ruler' } }],
      raw: { kind: 'anthropic', blocks: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'tool_use', id: 't1', name: 'search', input: { query: 'ruler' } }] },
    },
    { role: 'user', parts: [{ type: 'tool_result', id: 't1', content: '[]', isError: false }] },
  ],
};

it('builds a Messages API body without sampling parameters and replays raw blocks', () => {
  const body = anthropic.body(request) as Record<string, any>;
  expect(body).not.toHaveProperty('temperature');
  expect(body).toMatchObject({
    model: 'claude-opus-5-5', max_tokens: 64000, stream: true, system: 'You help.',
    output_config: { effort: 'medium' }, fallbacks: 'default', cache_control: { type: 'ephemeral' },
  });
  expect(body.tools[0]).toEqual({
    name: 'search', description: 'Find', input_schema: { type: 'object', properties: {} }, eager_input_streaming: true,
  });
  expect(body.messages[1].content[0]).toEqual({ type: 'thinking', thinking: '', signature: 'sig' });
  expect(body.messages[2].content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: '[]', is_error: false }]);
  expect(anthropic.body({ ...request, task: 'creative' })).toMatchObject({ output_config: { effort: 'high' } });
});

it('reads text, thinking and a tool call split across deltas', () => {
  const seen: string[] = [];
  const reader = anthropic.reader((t) => seen.push(t));
  const events = [
    { type: 'message_start', message: { id: 'm' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'look.' } },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu', name: 'search', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"baron"}' } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
    { type: 'message_stop' },
  ];
  for (const e of events) reader.push({ event: e.type, data: JSON.stringify(e) });
  const turn = reader.turn();
  expect(seen.join('')).toBe('Let me look.');
  expect(turn).toMatchObject({ text: 'Let me look.', stop: 'tool', calls: [{ id: 'tu', name: 'search', input: { query: 'baron' } }] });
  expect(turn.raw).toEqual({
    kind: 'anthropic',
    blocks: [
      { type: 'thinking', thinking: '', signature: 'abc' },
      { type: 'text', text: 'Let me look.' },
      { type: 'tool_use', id: 'tu', name: 'search', input: { query: 'baron' } },
    ],
  });
});

it('reports refusals, invalid tool JSON and stream errors', () => {
  const r = anthropic.reader(() => {});
  r.push({ event: 'content_block_start', data: JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'x', name: 'search', input: {} } }) });
  r.push({ event: 'content_block_delta', data: JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":' } }) });
  r.push({ event: 'message_delta', data: JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'refusal' } }) });
  expect(r.turn()).toMatchObject({ stop: 'refusal', calls: [{ id: 'x', input: { invalidJson: '{"query":' } }] });
  expect(() => anthropic.reader(() => {}).push({ event: 'error', data: JSON.stringify({ type: 'error', error: { message: 'Overloaded' } }) })).toThrow('Overloaded');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/anthropic.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/anthropic.ts
import type { SseEvent } from './sse.js';
import type { ChatRequest, Message, Stop, Turn } from './types.js';

export interface Adapter {
  body(req: ChatRequest): unknown;
  reader(onText: (text: string) => void): { push(e: SseEvent): void; turn(): Turn };
}

function content(m: Message): unknown[] {
  if (m.raw?.kind === 'anthropic') return m.raw.blocks;
  return m.parts.flatMap((p): unknown[] => {
    if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : [];
    if (p.type === 'tool_call') return [{ type: 'tool_use', id: p.id, name: p.name, input: p.input }];
    return [{ type: 'tool_result', tool_use_id: p.id, content: p.content, is_error: p.isError }];
  });
}

const STOPS: Record<string, Stop> = { tool_use: 'tool', max_tokens: 'length', refusal: 'refusal' };

export const anthropic: Adapter = {
  body(req) {
    return {
      model: req.model,
      max_tokens: req.maxTokens,
      stream: true,
      system: req.system,
      // API version 2026-10-21 rejects temperature; effort is the per-task control.
      output_config: { effort: req.task === 'creative' ? 'high' : 'medium' },
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema, eager_input_streaming: true })),
      messages: req.messages.map((m) => ({ role: m.role, content: content(m) })),
    };
  },
  reader(onText) {
    const blocks = new Map<number, Record<string, unknown>>();
    const json = new Map<number, string>();
    let stop: Stop = 'end';
    return {
      push({ data }) {
        const d = JSON.parse(data);
        switch (d.type) {
          case 'content_block_start':
            blocks.set(d.index, { ...d.content_block });
            break;
          case 'content_block_delta': {
            const b = blocks.get(d.index);
            if (!b) break;
            const delta = d.delta;
            if (delta.type === 'text_delta') {
              b.text = String(b.text ?? '') + delta.text;
              onText(delta.text);
            } else if (delta.type === 'thinking_delta') b.thinking = String(b.thinking ?? '') + delta.thinking;
            else if (delta.type === 'signature_delta') b.signature = delta.signature;
            else if (delta.type === 'input_json_delta') json.set(d.index, (json.get(d.index) ?? '') + delta.partial_json);
            break;
          }
          case 'message_delta':
            if (d.delta?.stop_reason) stop = STOPS[d.delta.stop_reason] ?? 'end';
            break;
          case 'error':
            throw new Error(d.error?.message ?? 'Provider error');
        }
      },
      turn() {
        const ordered = [...blocks.entries()].sort(([a], [b]) => a - b);
        for (const [i, b] of ordered) {
          if (b.type !== 'tool_use' || !json.has(i)) continue;
          try {
            b.input = JSON.parse(json.get(i)!);
          } catch {
            b.input = { invalidJson: json.get(i) }; // the tool rejects it and the model retries
          }
        }
        const list = ordered.map(([, b]) => b);
        return {
          text: list.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join(''),
          calls: list.filter((b) => b.type === 'tool_use').map((b) => ({ id: String(b.id), name: String(b.name), input: b.input })),
          stop,
          raw: { kind: 'anthropic', blocks: list },
        };
      },
    };
  },
};
```

Add `export * from './anthropic.js';` to `src/index.ts`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/anthropic.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): Anthropic Messages adapter with block replay"
```

---

### Task 4: OpenAI-compatible adapter

**Files:**
- Create: `packages/ai/src/openai.ts`
- Test: `packages/ai/test/openai.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/openai.test.ts
import { expect, it } from 'vitest';
import { openai } from '../src/openai.js';
import type { ChatRequest } from '../src/types.js';

const request: ChatRequest = {
  system: 'You help.', model: 'llama3.3', task: 'creative', maxTokens: 4096,
  tools: [{ name: 'search', description: 'Find', schema: { type: 'object', properties: {} } }],
  messages: [
    { role: 'user', parts: [{ type: 'text', text: 'Hi' }] },
    { role: 'assistant', parts: [{ type: 'text', text: 'Looking' }, { type: 'tool_call', id: 'c1', name: 'search', input: { query: 'x' } }],
      raw: { kind: 'anthropic', blocks: [] } },
    { role: 'user', parts: [{ type: 'tool_result', id: 'c1', content: 'none', isError: true }] },
  ],
};

it('builds a Chat Completions body and ignores another provider\'s raw blocks', () => {
  expect(openai.body(request)).toEqual({
    model: 'llama3.3', stream: true, temperature: 1, max_tokens: 4096,
    tools: [{ type: 'function', function: { name: 'search', description: 'Find', parameters: { type: 'object', properties: {} } } }],
    messages: [
      { role: 'system', content: 'You help.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Looking', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'Error: none' },
    ],
  });
  expect(openai.body({ ...request, task: 'precise', tools: [] })).toMatchObject({ temperature: 0.2 });
  expect(openai.body({ ...request, tools: [] })).not.toHaveProperty('tools');
});

it('assembles streamed text and tool calls, including servers that omit ids', () => {
  const seen: string[] = [];
  const reader = openai.reader((t) => seen.push(t));
  const chunks = [
    { choices: [{ delta: { content: 'One ' } }] },
    { choices: [{ delta: { content: 'moment' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'search', arguments: '{"que' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"q"}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, function: { name: 'list_types', arguments: '{}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  for (const c of chunks) reader.push({ event: 'message', data: JSON.stringify(c) });
  reader.push({ event: 'message', data: '[DONE]' });
  expect(seen.join('')).toBe('One moment');
  expect(reader.turn()).toEqual({
    text: 'One moment', stop: 'tool',
    calls: [{ id: 'a', name: 'search', input: { query: 'q' } }, { id: 'call_1', name: 'list_types', input: {} }],
  });
  expect(() => openai.reader(() => {}).push({ event: 'message', data: '{"error":{"message":"bad model"}}' })).toThrow('bad model');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/openai.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/openai.ts
import type { Adapter } from './anthropic.js';
import type { Stop } from './types.js';

export const openai: Adapter = {
  body(req) {
    const messages: unknown[] = [{ role: 'system', content: req.system }];
    for (const m of req.messages) {
      const text = m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
      if (m.role === 'assistant') {
        const calls = m.parts.flatMap((p) => (p.type === 'tool_call' ? [p] : []));
        messages.push({
          role: 'assistant',
          content: text || null,
          ...(calls.length && {
            tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })),
          }),
        });
        continue;
      }
      for (const p of m.parts)
        if (p.type === 'tool_result') messages.push({ role: 'tool', tool_call_id: p.id, content: p.isError ? 'Error: ' + p.content : p.content });
      if (text) messages.push({ role: 'user', content: text });
    }
    return {
      model: req.model,
      stream: true,
      temperature: req.task === 'creative' ? 1 : 0.2,
      max_tokens: req.maxTokens,
      ...(req.tools.length && {
        tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
      }),
      messages,
    };
  },
  reader(onText) {
    let text = '';
    let stop: Stop = 'end';
    const calls = new Map<number, { id: string; name: string; args: string }>();
    return {
      push({ data }) {
        if (data === '[DONE]') return;
        const d = JSON.parse(data);
        if (d.error) throw new Error(d.error.message ?? 'Provider error');
        const choice = d.choices?.[0];
        if (!choice) return;
        const delta = choice.delta ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          onText(delta.content);
        }
        for (const t of delta.tool_calls ?? []) {
          const index: number = t.index ?? calls.size;
          const call = calls.get(index) ?? { id: '', name: '', args: '' };
          if (t.id) call.id = t.id;
          if (t.function?.name) call.name += t.function.name;
          if (t.function?.arguments) call.args += t.function.arguments;
          calls.set(index, call);
        }
        if (choice.finish_reason)
          stop = choice.finish_reason === 'tool_calls' ? 'tool' : choice.finish_reason === 'length' ? 'length' : 'end';
      },
      turn() {
        const list = [...calls.entries()].sort(([a], [b]) => a - b).map(([index, c]) => {
          let input: unknown;
          try {
            input = c.args ? JSON.parse(c.args) : {};
          } catch {
            input = { invalidJson: c.args };
          }
          return { id: c.id || `call_${index}`, name: c.name, input };
        });
        return { text, calls: list, stop: list.length ? 'tool' : stop };
      },
    };
  },
};
```

Add `export * from './openai.js';` to `src/index.ts`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/openai.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): OpenAI-compatible adapter (OpenAI, Ollama, LM Studio)"
```

---

### Task 5: Provider chat and the agent loop

**Files:**
- Create: `packages/ai/src/agent.ts`
- Test: `packages/ai/test/agent.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/agent.test.ts
import { describe, expect, it } from 'vitest';
import { providerChat, runAgent } from '../src/agent.js';
import type { AiPort, Chat, Tool, Turn } from '../src/types.js';

const scripted = (turns: Turn[]): Chat => async (_req, _signal, onText) => {
  const t = turns.shift();
  if (!t) throw new Error('no more turns');
  if (t.text) onText(t.text);
  return t;
};
const echo: Tool = {
  name: 'echo', description: '', schema: {},
  async run(input) {
    if ((input as { fail?: boolean }).fail) throw new Error('bad input');
    return JSON.stringify(input);
  },
};
const base = { system: '', model: 'm', task: 'precise' as const, maxTokens: 100, tools: [echo] };

describe('runAgent', () => {
  it('runs tools, feeds results and errors back, and stops at a plain answer', async () => {
    const results: string[] = [];
    const out = await runAgent({
      ...base,
      chat: scripted([
        { text: '', stop: 'tool', calls: [{ id: '1', name: 'echo', input: { a: 1 } }, { id: '2', name: 'echo', input: { fail: true } }] },
        { text: '', stop: 'tool', calls: [{ id: '3', name: 'missing', input: {} }] },
        { text: 'Done.', stop: 'end', calls: [] },
      ]),
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'go' }] }],
      signal: new AbortController().signal,
      onText: () => {},
      onTool: (_c, r) => results.push(r.isError ? 'error: ' + r.content : r.content),
    });
    expect(results).toEqual(['{"a":1}', 'error: bad input', 'error: No tool named missing']);
    expect(out.stop).toBe('end');
    expect(out.messages).toHaveLength(6);
    expect(out.messages[2]).toEqual({
      role: 'user',
      parts: [
        { type: 'tool_result', id: '1', content: '{"a":1}', isError: false },
        { type: 'tool_result', id: '2', content: 'bad input', isError: true },
      ],
    });
  });

  it('stops after the step limit and on abort', async () => {
    const loop: Turn = { text: '', stop: 'tool', calls: [{ id: 'x', name: 'echo', input: {} }] };
    const out = await runAgent({
      ...base, maxSteps: 2, chat: scripted([loop, loop, loop]), messages: [],
      signal: new AbortController().signal, onText: () => {}, onTool: () => {},
    });
    expect(out.stop).toBe('steps');
    const abort = new AbortController();
    abort.abort();
    await expect(runAgent({ ...base, chat: scripted([loop]), messages: [], signal: abort.signal, onText: () => {}, onTool: () => {} }))
      .rejects.toThrow();
  });
});

describe('providerChat', () => {
  it('streams through the port and parses the provider events', async () => {
    let sent = '';
    const port: AiPort = {
      status: async () => null,
      configure: async () => {},
      async stream(body, onChunk) {
        sent = body;
        const sse = 'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n';
        onChunk(new TextEncoder().encode(sse));
      },
    };
    const text: string[] = [];
    const turn = await providerChat(port, 'openai')({ ...base, tools: [], messages: [] }, new AbortController().signal, (t) => text.push(t));
    expect(JSON.parse(sent).model).toBe('m');
    expect(turn).toEqual({ text: 'Hi', calls: [], stop: 'end' });
    expect(text).toEqual(['Hi']);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/agent.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/agent.ts
import { anthropic } from './anthropic.js';
import { openai } from './openai.js';
import { sseParser } from './sse.js';
import type { AiPort, Chat, ChatRequest, Message, Part, ProviderKind, Tool, ToolCall } from './types.js';

/** Tool results longer than this are cut; the model is told so. */
export const MAX_TOOL_RESULT = 20_000;
export const MAX_STEPS = 12;

export function providerChat(port: AiPort, kind: ProviderKind): Chat {
  const adapter = kind === 'anthropic' ? anthropic : openai;
  return async (req, signal, onText) => {
    const reader = adapter.reader(onText);
    let failure: unknown;
    const feed = sseParser((e) => {
      if (failure) return;
      try {
        reader.push(e);
      } catch (err) {
        failure = err;
      }
    });
    await port.stream(JSON.stringify(adapter.body(req)), (bytes) => feed(bytes), signal);
    feed(null);
    if (failure) throw failure;
    return reader.turn();
  };
}

export interface AgentOptions extends Omit<ChatRequest, 'tools' | 'messages'> {
  chat: Chat;
  tools: Tool[];
  messages: Message[];
  maxSteps?: number;
  signal: AbortSignal;
  onText(text: string): void;
  onTool(call: ToolCall, result: { content: string; isError: boolean }): void;
  /** Called after each assistant turn, before its tools run. */
  onTurn?(): void;
}
export interface AgentResult {
  messages: Message[];
  stop: 'end' | 'length' | 'refusal' | 'steps';
}

/** Append-only: earlier messages are never edited, so providers that check replayed thinking accept the history. */
export async function runAgent(o: AgentOptions): Promise<AgentResult> {
  const messages = [...o.messages];
  const tools = new Map(o.tools.map((t) => [t.name, t]));
  const specs = o.tools.map(({ name, description, schema }) => ({ name, description, schema }));
  for (let step = 0; step < (o.maxSteps ?? MAX_STEPS); step++) {
    o.signal.throwIfAborted();
    const turn = await o.chat(
      { system: o.system, model: o.model, task: o.task, maxTokens: o.maxTokens, tools: specs, messages },
      o.signal,
      o.onText,
    );
    const parts: Part[] = [];
    if (turn.text) parts.push({ type: 'text', text: turn.text });
    for (const c of turn.calls) parts.push({ type: 'tool_call', ...c });
    messages.push({ role: 'assistant', parts, ...(turn.raw && { raw: turn.raw }) });
    o.onTurn?.();
    if (turn.stop === 'refusal') return { messages, stop: 'refusal' };
    if (!turn.calls.length) return { messages, stop: turn.stop === 'length' ? 'length' : 'end' };
    const results: Part[] = [];
    for (const call of turn.calls) {
      o.signal.throwIfAborted();
      let content: string;
      let isError = false;
      try {
        const tool = tools.get(call.name);
        if (!tool) throw new Error(`No tool named ${call.name}`);
        content = await tool.run(call.input, o.signal);
      } catch (e) {
        if (o.signal.aborted) throw e;
        content = e instanceof Error ? e.message : String(e);
        isError = true;
      }
      if (content.length > MAX_TOOL_RESULT) content = content.slice(0, MAX_TOOL_RESULT) + '\n…(cut; ask for less)';
      o.onTool(call, { content, isError });
      results.push({ type: 'tool_result', id: call.id, content, isError });
    }
    messages.push({ role: 'user', parts: results });
  }
  return { messages, stop: 'steps' };
}
```

Add `export * from './agent.js';` to `src/index.ts`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/agent.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): provider chat over the port and the tool loop"
```

---

### Task 6: Local rows in the world database (layout v5)

**Files:**
- Modify: `packages/storage/src/migrate.ts`, `packages/storage/src/world-store.ts`
- Test: `packages/storage/test/local.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/storage/test/local.test.ts
import { expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@worldstack/core';
import { StorageError, WorldStore } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const quiet = { snapshotOnOpen: false };

it('keeps local rows per kind across reopen and refuses bad input', async () => {
  const dir = await tempDir();
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  await world.putLocal('proposal', 'p1', { a: 1 });
  await world.putLocal('proposal', 'p2', { a: 2 });
  await world.putLocal('history', 'h1', ['x']);
  await world.putLocal('proposal', 'p1', { a: 3 });
  await expect(world.putLocal('Bad Kind', 'x', 1)).rejects.toThrow(StorageError);
  await expect(world.putLocal('proposal', 'big', 'x'.repeat(1_100_000))).rejects.toThrow(StorageError);
  await world.close();

  const again = await WorldStore.open(dir, nodePlatform, quiet);
  expect(await again.listLocal('proposal')).toEqual([{ a: 3 }, { a: 2 }]);
  await again.deleteLocal('proposal', 'p1');
  expect(await again.listLocal('proposal')).toEqual([{ a: 2 }]);
  expect(await again.listLocal('history')).toEqual([['x']]);
  again.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
  await again.close();

  const ro = await WorldStore.open(dir, nodePlatform, quiet);
  await expect(ro.putLocal('proposal', 'p3', {})).rejects.toThrow(StorageError);
  await ro.close();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/storage exec vitest run test/local.test.ts`
Expected: FAIL, `putLocal` is not a function.

- [ ] **Step 3: Layout v5** in `packages/storage/src/migrate.ts`, after `V4`:

```ts
/**
 * Rows kept on this computer only, never synced or mirrored (Plan 8: proposals, generation history, settings).
 * `data` is JSON; `seq` keeps insertion order.
 */
const V5 = `
CREATE TABLE local (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (kind, id));
`;
```

Set `DB_VERSION = 5` and `STEPS = [V1, V2, V3, V4, V5]`.

- [ ] **Step 4: Methods** in `packages/storage/src/world-store.ts`, after `deleteBattleMap`:

```ts
  /** Rows of one kind, oldest first. Kept on this computer only: never synced, mirrored or sent to the server. */
  async listLocal(kind: string): Promise<unknown[]> {
    this.#assertOpen();
    const rows = await this.queue.run(() =>
      this.db.all<{ data: string }>('SELECT data FROM local WHERE kind = ? ORDER BY seq', [kind]));
    return rows.map((r) => JSON.parse(r.data) as unknown);
  }

  async putLocal(kind: string, id: string, value: unknown): Promise<void> {
    this.#assertWritable();
    const data = JSON.stringify(value);
    if (!/^[a-z-]{1,40}$/.test(kind) || !id || id.length > 200 || data.length > 1_000_000)
      throw new StorageError('Invalid local row');
    // Replacing keeps the row's original position, so edits don't reorder lists.
    await this.queue.run(() => this.db.run(
      `INSERT INTO local (kind, id, data, seq) VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM local))
       ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data`,
      [kind, id, data],
    ));
  }

  async deleteLocal(kind: string, id: string): Promise<void> {
    this.#assertWritable();
    await this.queue.run(() => this.db.run('DELETE FROM local WHERE kind = ? AND id = ?', [kind, id]));
  }
```

Do not call `#notify` (the sync client would schedule a sync on every write).

In `packages/storage/test/time.test.ts`, the helper that rolls a world back to layout 1 drops each newer table; add `await db.exec('DROP TABLE IF EXISTS local');` after its `DROP TABLE IF EXISTS battlemaps` line, or the four "changes caused by an event" tests fail with "table local already exists".

- [ ] **Step 5: Run storage tests**

Run: `pnpm --filter @worldstack/storage test && pnpm --filter @worldstack/storage typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): local rows table (layout v5)"
```

---

### Task 7: Proposals

**Files:**
- Create: `packages/ai/src/diff.ts`, `packages/ai/src/proposals.ts`
- Test: `packages/ai/test/proposals.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/proposals.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { lineDiff } from '../src/diff.js';
import { applyProposal, isProposal, listProposals, previewProposal, saveProposal, type Proposal } from '../src/proposals.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function world() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const w = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(w.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Title', kind: 'text' }] });
  const doc = await w.createEntity(person.id, 'Velk');
  const id = C.entityMeta(doc).id;
  const read = () => w.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(w.index), d, true));
  return { w, person, id, read };
}
const meta = { created: 1, author: 'chat', note: '' };

it('diffs lines', () => {
  expect(lineDiff('a\nb\nc', 'a\nc\nd')).toEqual([
    { op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: ' ', text: 'c' }, { op: '+', text: 'd' },
  ]);
  expect(lineDiff('', 'x')).toEqual([{ op: '+', text: 'x' }]);
});

describe('proposals', () => {
  it('previews an edit without changing the world, then applies it', async () => {
    const { w, id, read } = await world();
    const base = await read();
    const proposed = base.replace('name: Velk', 'name: Baron Velk').replace('---\n', '---\nTitle: Baron\n') + '\nRules the marsh.\n';
    const p: Proposal = { ...meta, id: 'p1', kind: 'edit', entityId: id, base, proposed };
    expect(isProposal(p)).toBe(true);
    const preview = await previewProposal(w, p);
    expect(preview).toMatchObject({ title: 'Edit Velk', stale: false, problems: [] });
    expect(preview.diff.filter((l) => l.op === '+').map((l) => l.text)).toEqual(
      expect.arrayContaining(['Title: Baron', 'name: Baron Velk', 'Rules the marsh.']),
    );
    expect(await read()).toBe(base);
    expect(C.getEntry(w.index, id)?.name).toBe('Velk');
    expect(await applyProposal(w, p)).toEqual([]);
    expect(C.getEntry(w.index, id)?.name).toBe('Baron Velk');
    expect(await read()).toContain('Rules the marsh.');
    await w.close();
  });

  it('marks stale edits and keeps changes made since', async () => {
    const { w, person, id, read } = await world();
    const base = await read();
    await w.withEntity(id, (d) => C.setField(w.index, d, person.fields[0]!.id, 'Lord'));
    const p: Proposal = { ...meta, id: 'p2', kind: 'edit', entityId: id, base, proposed: base + '\nA new line.\n' };
    expect((await previewProposal(w, p)).stale).toBe(true);
    await applyProposal(w, p);
    const now = await read();
    expect(now).toContain('Title: Lord');
    expect(now).toContain('A new line.');
    await w.close();
  });

  it('creates entities and types, reports problems, and stores proposals locally', async () => {
    const { w, person } = await world();
    const entity: Proposal = { ...meta, id: 'p3', kind: 'entity', typeId: person.id, proposed: '---\nname: Mira\nTitle: Smuggler\n---\n\nKnows the tunnels.\n' };
    const bad: Proposal = { ...meta, id: 'p4', kind: 'entity', typeId: person.id, proposed: '---\nname: Odo\nrank: 3\n---\n' };
    const type: Proposal = { ...meta, id: 'p5', kind: 'type', def: { name: 'Ship', icon: 'book', color: '#123456', fields: [{ label: 'Crew', kind: 'number' }] } };
    expect((await previewProposal(w, bad)).problems).toEqual(['rank: no such field']);
    expect((await previewProposal(w, entity)).problems).toEqual([]);
    expect(C.listEntries(w.index).map((e) => e.name)).toEqual(['Velk']);
    await applyProposal(w, entity);
    await applyProposal(w, type);
    expect(C.listEntries(w.index).map((e) => e.name).sort()).toEqual(['Mira', 'Velk']);
    expect(C.listTypes(w.index).map((t) => t.name)).toContain('Ship');
    await saveProposal(w, type);
    await w.putLocal('proposal', 'junk', { kind: 'nope' });
    expect((await listProposals(w)).map((p) => p.id)).toEqual(['p5']);
    await w.close();
  });
});
```

The `@worldstack/storage/node` import needs `@types/node` (already a dev dependency) and resolves through the storage package's `./node` export.

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/proposals.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Diff**

```ts
// packages/ai/src/diff.ts
export type DiffLine = { op: ' ' | '-' | '+'; text: string };

/** Line diff on a longest common subsequence; fine for entity-sized files. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ op: ' ', text: a[i]! });
      i++;
      j++;
    } else if (j < b.length && (i === a.length || t[i]![j + 1]! >= t[i + 1]![j]!)) out.push({ op: '+', text: b[j++]! });
    else out.push({ op: '-', text: a[i++]! });
  }
  return out;
}
```

- [ ] **Step 4: Proposals**

```ts
// packages/ai/src/proposals.ts
import * as Y from 'yjs';
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { lineDiff, type DiffLine } from './diff.js';

export type Proposal = { id: string; created: number; author: string; note: string } & (
  | { kind: 'edit'; entityId: string; base: string; proposed: string }
  | { kind: 'entity'; typeId: string; proposed: string }
  | { kind: 'type'; def: C.NewTypeDef }
);
export interface Preview {
  title: string;
  /** The entity changed since the proposal was made; the diff shows the merged result. */
  stale: boolean;
  problems: string[];
  diff: DiffLine[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 200_000) => typeof v === 'string' && v.length <= max;

export function isProposal(v: unknown): v is Proposal {
  if (!isObj(v) || !isStr(v.id, 100) || typeof v.created !== 'number' || !isStr(v.author, 100) || !isStr(v.note, 2000)) return false;
  if (v.kind === 'edit') return isStr(v.entityId, 100) && isStr(v.base) && isStr(v.proposed);
  if (v.kind === 'entity') return isStr(v.typeId, 100) && isStr(v.proposed);
  return v.kind === 'type' && isObj(v.def) && typeof v.def.name === 'string' && Array.isArray(v.def.fields);
}

function clone(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function applyEdit(ctx: C.MirrorContext, doc: Y.Doc, p: Extract<Proposal, { kind: 'edit' }>): string[] {
  const base = C.parseEntityFile(p.base);
  const theirs = C.parseEntityFile(p.proposed);
  const problems = C.applyEntityFile(ctx, doc, base, theirs);
  const name = theirs.front.name;
  if (typeof name === 'string' && name.trim() && name !== base.front.name) C.renameEntity(ctx.index, doc, name.trim());
  return problems;
}
function newName(p: Extract<Proposal, { kind: 'entity' }>): string {
  const name = C.parseEntityFile(p.proposed).front.name;
  if (typeof name !== 'string' || !name.trim()) throw new Error('the file needs a name: line');
  return name.trim();
}

/** What accepting would do, computed on copies: the world is not changed. */
export async function previewProposal(world: WorldStore, p: Proposal): Promise<Preview> {
  try {
    if (p.kind === 'edit') {
      const entry = C.getEntry(world.index, p.entityId);
      if (!entry) return { title: 'Edit (entity deleted)', stale: true, problems: ['the entity no longer exists'], diff: [] };
      return await world.withEntity(p.entityId, (doc) => {
        const ctx = C.mirrorContext(clone(world.index));
        const current = C.entityToMarkdown(ctx, doc, true);
        const draft = clone(doc);
        const problems = applyEdit(ctx, draft, p);
        return { title: `Edit ${entry.name}`, stale: current !== p.base, problems, diff: lineDiff(current, C.entityToMarkdown(ctx, draft, true)) };
      });
    }
    if (p.kind === 'entity') {
      const index = clone(world.index);
      const type = C.getType(index, p.typeId);
      if (!type) return { title: 'New entity', stale: true, problems: ['the type no longer exists'], diff: [] };
      const { doc } = C.createEntity(index, p.typeId, newName(p));
      const ctx = C.mirrorContext(index);
      const problems = C.applyEntityFile(ctx, doc, undefined, C.parseEntityFile(p.proposed));
      return { title: `New ${type.name}: ${newName(p)}`, stale: false, problems, diff: lineDiff('', C.entityToMarkdown(ctx, doc, true)) };
    }
    const problems: string[] = [];
    try {
      C.addType(clone(world.index), p.def);
    } catch (e) {
      problems.push(message(e));
    }
    const lines = [`type: ${p.def.name}`, ...p.def.fields.map((f) => `field: ${f.label} (${f.kind})`)];
    return { title: `New type: ${p.def.name}`, stale: false, problems, diff: lines.map((text) => ({ op: '+', text })) };
  } catch (e) {
    return { title: 'Proposal', stale: true, problems: [message(e)], diff: [] };
  }
}

/** Applies a proposal and returns the fields that could not be applied. */
export async function applyProposal(world: WorldStore, p: Proposal): Promise<string[]> {
  if (p.kind === 'edit') return world.withEntity(p.entityId, (doc) => applyEdit(C.mirrorContext(world.index), doc, p));
  if (p.kind === 'entity') {
    const doc = await world.createEntity(p.typeId, newName(p));
    return C.applyEntityFile(C.mirrorContext(world.index), doc, undefined, C.parseEntityFile(p.proposed));
  }
  C.addType(world.index, p.def);
  return [];
}

export async function listProposals(world: WorldStore): Promise<Proposal[]> {
  return (await world.listLocal('proposal')).filter(isProposal);
}
export const saveProposal = (world: WorldStore, p: Proposal) => world.putLocal('proposal', p.id, p);
export const dropProposal = (world: WorldStore, id: string) => world.deleteLocal('proposal', id);
```

If `withEntity` throws for an entity that is not loaded, check `WorldStore.#withDoc` and load it with `world.entity(id)` first.

Add `export * from './diff.js';` and `export * from './proposals.js';` to `src/index.ts`.

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/proposals.test.ts`
Expected: PASS (4 tests). If the edit test's frontmatter replacement does not match the exact text `entityToMarkdown` writes, print `base` once and adjust the `replace` calls; the behaviour under test stays the same.

- [ ] **Step 6: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): proposals with preview, three-way apply and local storage"
```

---

### Task 8: World tools

**Files:**
- Create: `packages/ai/src/args.ts`, `packages/ai/src/world-tools.ts`
- Test: `packages/ai/test/world-tools.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/world-tools.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import type { Proposal } from '../src/proposals.js';
import { worldTools } from '../src/world-tools.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

it('reads only visible entities and proposes instead of writing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(world.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Title', kind: 'text' }, { label: 'Secret', kind: 'text', gmOnly: true }] });
  const velk = C.entityMeta(await world.createEntity(person.id, 'Velk')).id;
  const hidden = C.entityMeta(await world.createEntity(person.id, 'Hidden')).id;
  await world.flush();
  const saved: Proposal[] = [];
  const tools = worldTools({
    world,
    visible: (e) => e.id !== hidden,
    propose: { author: 'chat', save: async (p) => void saved.push(p) },
  });
  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);

  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'propose_edit', 'propose_entity', 'propose_type']);
  expect(JSON.parse(await run('list_entities', {}))).toEqual([{ id: velk, name: 'Velk', type: 'Character' }]);
  expect(JSON.parse(await run('list_types', {}))[0].fields).toEqual([{ label: 'Title', kind: 'text' }]);
  expect(await run('read_entity', { id: velk })).toContain('name: Velk');
  await expect(run('read_entity', { id: hidden })).rejects.toThrow('no entity');
  await expect(run('read_entity', {})).rejects.toThrow('id must be');
  expect(JSON.parse(await run('search', { query: 'Velk' })).map((h: { id: string }) => h.id)).toEqual([velk]);

  const file = await run('read_entity', { id: velk });
  expect(await run('propose_edit', { entityId: velk, markdown: file.replace('---\n', '---\nTitle: Baron\n'), note: 'Give him a title' })).toMatch(/^Proposed/);
  await expect(run('propose_edit', { entityId: velk, markdown: file.replace('---\n', '---\nrank: 2\n') })).rejects.toThrow('rank: no such field');
  await run('propose_entity', { type: 'character', markdown: '---\nname: Mira\n---\nA smuggler.' });
  await run('propose_type', { name: 'Ship', fields: [{ label: 'Crew', kind: 'number' }] });
  expect(saved.map((p) => p.kind)).toEqual(['edit', 'entity', 'type']);
  expect(C.listEntries(world.index)).toHaveLength(2);

  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).not.toContain('propose_edit');
  await world.close();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/world-tools.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Argument helpers**

```ts
// packages/ai/src/args.ts
type Kind = 'string' | 'number' | 'object' | 'array' | 'boolean';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads one tool argument; throws a message the model can act on. */
export function arg<T = unknown>(input: unknown, key: string, kind: Kind, optional = false): T {
  const v = isObj(input) ? input[key] : undefined;
  if (v === undefined || v === null) {
    if (optional) return undefined as T;
    throw new Error(`${key} must be a ${kind}`);
  }
  const ok = kind === 'array' ? Array.isArray(v) : kind === 'object' ? isObj(v) : kind === 'number' ? Number.isFinite(v) : typeof v === kind;
  if (!ok || (kind === 'string' && !(v as string).trim())) throw new Error(`${key} must be a ${kind}`);
  return v as T;
}

export const schema = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: 'object', properties, required, additionalProperties: false });
export const str = (description: string) => ({ type: 'string', description });
export const num = (description: string) => ({ type: 'number', description });
```

- [ ] **Step 4: World tools**

```ts
// packages/ai/src/world-tools.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { arg, num, schema, str } from './args.js';
import { previewProposal, type Proposal } from './proposals.js';
import type { Tool } from './types.js';

export interface WorldAccess {
  world: WorldStore;
  /** Same filter as the navigator: hides entries outside the viewing date for restricted users. */
  visible(entry: C.IndexEntry): boolean;
  /** Present only when the user can edit the world. */
  propose?: { author: string; save(p: Proposal): Promise<void> };
}

const json = (v: unknown) => JSON.stringify(v);

export function worldTools(a: WorldAccess): Tool[] {
  const { world } = a;
  const index = world.index;
  const typeName = (id: string) => C.getType(index, id)?.name ?? id;
  const visibleEntry = (id: string) => {
    const e = C.getEntry(index, id);
    if (!e || !a.visible(e)) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
    return e;
  };
  const markdown = (id: string) => world.withEntity(id, (doc) => C.entityToMarkdown(C.mirrorContext(index), doc, true));
  const findType = (wanted: string) => {
    const t = C.listTypes(index).find((t) => t.id === wanted || t.name.toLowerCase() === wanted.trim().toLowerCase());
    if (!t) throw new Error(`No type "${wanted}". Types: ${C.listTypes(index).map((t) => t.name).join(', ')}`);
    return t;
  };
  async function propose(p: Proposal): Promise<string> {
    const { problems } = await previewProposal(world, p);
    if (problems.length) throw new Error('Not proposed. Fix these and try again: ' + problems.join('; '));
    await a.propose!.save(p);
    return `Proposed. The GM will review it in the Proposals tab (id ${p.id}).`;
  }
  const meta = (input: unknown) => ({
    id: C.newId(), created: Date.now(), author: a.propose!.author, note: arg<string>(input, 'note', 'string', true) ?? '',
  });

  const tools: Tool[] = [
    {
      name: 'search',
      description: 'Full-text search over entity names, field values and page text. Returns ids, names, types and snippets.',
      schema: schema({ query: str('Words to find'), limit: num('Maximum results, default 20, at most 50') }, ['query']),
      async run(input) {
        const limit = Math.min(arg<number>(input, 'limit', 'number', true) ?? 20, 50);
        const hits = await world.search(arg<string>(input, 'query', 'string'), limit * 2);
        return json(hits.flatMap((h) => {
          const e = C.getEntry(index, h.id);
          return e && a.visible(e) ? [{ id: h.id, name: h.name, type: typeName(e.typeId), snippet: h.snippet }] : [];
        }).slice(0, limit));
      },
    },
    {
      name: 'list_types',
      description: 'The entity types of this world and their fields. Field labels are the keys used in entity files.',
      schema: schema({}),
      async run() {
        return json(C.listTypes(index).map((t) => ({
          id: t.id, name: t.name,
          fields: t.fields.filter((f) => !f.gmOnly).map((f) => ({ label: f.label, kind: f.kind, ...(Object.keys(f.options).length && { options: f.options }) })),
        })));
      },
    },
    {
      name: 'list_entities',
      description: 'Entities in this world, optionally of one type (id or name). At most 300.',
      schema: schema({ type: str('Type id or name') }),
      async run(input) {
        const wanted = arg<string>(input, 'type', 'string', true);
        const typeId = wanted ? findType(wanted).id : undefined;
        return json(C.listEntries(index, typeId).filter(a.visible).slice(0, 300).map((e) => ({ id: e.id, name: e.name, type: typeName(e.typeId) })));
      },
    },
    {
      name: 'read_entity',
      description: 'One entity as a Markdown file: YAML frontmatter with its fields (dated values as timelines) and its page text. Links are written [[Name]].',
      schema: schema({ id: str('Entity id') }, ['id']),
      async run(input) {
        const id = arg<string>(input, 'id', 'string');
        visibleEntry(id);
        return markdown(id);
      },
    },
    {
      name: 'timeline',
      description: 'Dated facts. With entityId: that entity\'s lifespan and every dated field value. Without: every entity whose lifespan overlaps the from/to window (events, reigns, lives). Dates use the world calendar, as in entity files.',
      schema: schema({ entityId: str('Entity id'), from: str('Start date, inclusive'), to: str('End date, exclusive') }),
      async run(input) {
        const ctx = C.mirrorContext(index);
        const resolve = C.resolver(index);
        const id = arg<string>(input, 'entityId', 'string', true);
        const from = arg<string>(input, 'from', 'string', true);
        const to = arg<string>(input, 'to', 'string', true);
        const window = from || to ? ctx.parseBound({ ...(from && { from }), ...(to && { to }) }) : {};
        if (!window) throw new Error('Cannot read those dates. Write them the way entity files do.');
        const lo = C.startOf(window, resolve);
        const hi = window.to === undefined ? Infinity : resolve(window.to) ?? Infinity;
        const overlaps = (r: C.Range) => C.startOf(r, resolve) < hi && (r.to === undefined ? Infinity : resolve(r.to) ?? Infinity) > lo;
        const out: Record<string, unknown>[] = [];
        const entries = id ? [visibleEntry(id)] : C.listEntries(index).filter(a.visible);
        for (const e of entries)
          if (e.exists && overlaps(e.exists)) out.push({ entity: e.name, id: e.id, type: typeName(e.typeId), what: 'exists', ...ctx.bound(e.exists) });
        if (id) {
          const type = C.getType(index, entries[0]!.typeId);
          await world.withEntity(id, (doc) => {
            const values = C.getFieldValues(doc);
            for (const f of type?.fields ?? []) {
              const v = values[f.id];
              if (f.gmOnly || !C.isTimeline(v)) continue;
              for (const t of v.timeline)
                if (overlaps(t)) out.push({ field: f.label, value: C.formatValue(ctx, f, t.value), ...ctx.bound(C.rangeOf(t)) });
            }
          });
        }
        return json(out.slice(0, 300));
      },
    },
  ];
  if (!a.propose) return tools;
  tools.push(
    {
      name: 'propose_edit',
      description: 'Propose a change to one entity. Send the COMPLETE revised file in the read_entity format (read it first). Only your differences are proposed; the GM accepts or rejects. You cannot change the world directly.',
      schema: schema({ entityId: str('Entity id'), markdown: str('The complete revised file'), note: str('One line for the GM: what and why') }, ['entityId', 'markdown']),
      async run(input) {
        const entityId = arg<string>(input, 'entityId', 'string');
        visibleEntry(entityId);
        return propose({ ...meta(input), kind: 'edit', entityId, base: await markdown(entityId), proposed: arg<string>(input, 'markdown', 'string') });
      },
    },
    {
      name: 'propose_entity',
      description: 'Propose a new entity: a Markdown file with a name: line, field labels as keys, and page text after the frontmatter. Call list_types first for the field labels.',
      schema: schema({ type: str('Type id or name'), markdown: str('The new file'), note: str('One line for the GM') }, ['type', 'markdown']),
      async run(input) {
        return propose({ ...meta(input), kind: 'entity', typeId: findType(arg<string>(input, 'type', 'string')).id, proposed: arg<string>(input, 'markdown', 'string') });
      },
    },
    {
      name: 'propose_type',
      description: 'Propose a new entity type. Field kinds: text, number, date, boolean, select (options.choices), link, image, list.',
      schema: schema({
        name: str('Type name'), icon: str('Icon name, default book'), color: str('Hex colour like #6b7a3a'),
        fields: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, kind: { type: 'string' }, options: { type: 'object' } }, required: ['label', 'kind'] } },
        note: str('One line for the GM'),
      }, ['name', 'fields']),
      async run(input) {
        const def: C.NewTypeDef = {
          name: arg<string>(input, 'name', 'string'),
          icon: arg<string>(input, 'icon', 'string', true) ?? 'book',
          color: arg<string>(input, 'color', 'string', true) ?? '#6b6b6b',
          fields: arg<C.NewFieldDef[]>(input, 'fields', 'array'),
        };
        return propose({ ...meta(input), kind: 'type', def });
      },
    },
  );
  return tools;
}
```

`ctx.parseBound` returns `undefined` for unreadable dates; `{}` (no window) means all time. If `C.formatValue` rejects a plain (non-timeline) value for its field kind, format with `JSON.stringify(t.value)` instead.

Add `export * from './args.js';` and `export * from './world-tools.js';` to `src/index.ts`.

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/world-tools.test.ts`
Expected: PASS. If search returns nothing, the indexer may need a flush before searching; the test calls `world.flush()` after creating entities, and you may need to `await` the indexer the same way `world-store.test.ts` does in its search test.

- [ ] **Step 6: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): world tools for reading and proposing"
```

---

### Task 9: MCP handler

**Files:**
- Create: `packages/ai/src/mcp.ts`
- Test: `packages/ai/test/mcp.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/mcp.test.ts
import { expect, it } from 'vitest';
import { handleMcp } from '../src/mcp.js';
import type { Tool } from '../src/types.js';

const tools: Tool[] = [
  { name: 'echo', description: 'Echo', schema: { type: 'object' }, run: async (i) => JSON.stringify(i) },
  { name: 'boom', description: 'Fails', schema: { type: 'object' }, run: async () => { throw new Error('nope'); } },
];
const info = { name: 'WorldStack', version: '0.1.0' };
const call = async (msg: unknown) => {
  const r = await handleMcp(typeof msg === 'string' ? msg : JSON.stringify(msg), tools, info);
  return r === null ? null : JSON.parse(r);
};

it('implements initialize, ping, tools/list and tools/call', async () => {
  expect(await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).toEqual({
    jsonrpc: '2.0', id: 1,
    result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: info },
  });
  expect((await call({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).result.protocolVersion).toBe('2025-06-18');
  expect(await call({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  expect(await call({ jsonrpc: '2.0', id: 3, method: 'ping' })).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
  expect((await call({ jsonrpc: '2.0', id: 4, method: 'tools/list' })).result.tools).toEqual([
    { name: 'echo', description: 'Echo', inputSchema: { type: 'object' } },
    { name: 'boom', description: 'Fails', inputSchema: { type: 'object' } },
  ]);
  expect((await call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'echo', arguments: { a: 1 } } })).result)
    .toEqual({ content: [{ type: 'text', text: '{"a":1}' }], isError: false });
  expect((await call({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'boom' } })).result)
    .toEqual({ content: [{ type: 'text', text: 'nope' }], isError: true });
});

it('returns JSON-RPC errors', async () => {
  expect((await call('{')).error.code).toBe(-32700);
  expect((await call([])).error.code).toBe(-32600);
  expect((await call({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nope' } })).error.code).toBe(-32602);
  expect((await call({ jsonrpc: '2.0', id: 8, method: 'resources/list' })).error.code).toBe(-32601);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/mcp.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/mcp.ts
import type { Tool } from './types.js';

export const MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const result = (id: unknown, value: unknown) => JSON.stringify({ jsonrpc: '2.0', id, result: value });
const error = (id: unknown, code: number, message: string) => JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });

/** One JSON-RPC message in, the reply out; null for notifications (the server answers 202). */
export async function handleMcp(body: string, tools: Tool[], info: { name: string; version: string }): Promise<string | null> {
  let msg: unknown;
  try {
    msg = JSON.parse(body);
  } catch {
    return error(null, -32700, 'Parse error');
  }
  if (!isObj(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(isObj(msg) ? msg.id ?? null : null, -32600, 'Invalid Request');
  if (!('id' in msg)) return null;
  const { id } = msg;
  const params = isObj(msg.params) ? msg.params : {};
  switch (msg.method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      const protocolVersion = typeof asked === 'string' && MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0];
      return result(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: info });
    }
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema })) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return error(id, -32602, `Unknown tool: ${String(params.name)}`);
      try {
        return result(id, { content: [{ type: 'text', text: await tool.run(params.arguments ?? {}) }], isError: false });
      } catch (e) {
        return result(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      return error(id, -32601, 'Method not found');
  }
}
```

Add `export * from './mcp.js';` to `src/index.ts`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/mcp.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): MCP JSON-RPC handler"
```

---

### Task 10: System prompt and settings

**Files:**
- Create: `packages/ai/src/prompts.ts`, `packages/ai/src/settings.ts`
- Test: `packages/ai/test/prompts.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/prompts.test.ts
import { expect, it } from 'vitest';
import { worldPrompt } from '../src/prompts.js';
import { defaultSettings } from '../src/settings.js';

it('describes the world and the rules of engagement', () => {
  const p = worldPrompt({ world: 'Ashfall', date: '3 Frostmoon 1203', open: 'Baron Velk', canPropose: true });
  expect(p).toContain('"Ashfall"');
  expect(p).toContain('3 Frostmoon 1203');
  expect(p).toContain('Baron Velk');
  expect(p).toContain('propose_');
  expect(worldPrompt({ world: 'Ashfall', canPropose: false })).toContain('cannot propose');
});

it('defaults to Claude Opus 5.5 with a large output budget, and small budgets for local servers', () => {
  expect(defaultSettings('anthropic')).toEqual({ creative: 'claude-opus-5-5', precise: 'claude-opus-5-5', maxTokens: 64000 });
  expect(defaultSettings('openai').maxTokens).toBe(4096);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/prompts.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/prompts.ts
export interface WorldPromptInput {
  world: string;
  /** Campaign date in the world calendar. */
  date?: string;
  /** The entity the user has open. */
  open?: string;
  /** Extra context sections (8b and 8c add rules and party). */
  extra?: string[];
  canPropose: boolean;
}

export function worldPrompt(i: WorldPromptInput): string {
  return [
    `You are the assistant inside WorldStack for the tabletop world "${i.world}". The user is its game master (or a player in it).`,
    'Read before you answer. Use search, list_entities, read_entity and timeline to find what the world records; never invent facts about this world. When the world does not record something, say so, then offer ideas clearly marked as suggestions.',
    'Check suggestions against everything recorded: geography, factions, history, dates and existing characters. Point out contradictions you notice.',
    'Write entity names as [[Name]] so the app can link them.',
    i.canPropose
      ? 'You cannot change the world directly. To change or add something, call propose_edit, propose_entity or propose_type; the GM reviews each proposal. Propose only what the user asked for.'
      : 'You cannot propose changes in this world; answer and suggest only.',
    'Be specific and surprising. Prefer concrete names, motives, sensory details and consequences tied to this world over generic fantasy. Avoid stock names and clichés.',
    ...(i.extra ?? []),
    // Volatile lines last, so the stable part of the prompt can be cached.
    i.date ? `Campaign date: ${i.date}.` : '',
    i.open ? `The user has "${i.open}" open.` : '',
  ].filter(Boolean).join('\n\n');
}
```

```ts
// packages/ai/src/settings.ts
import type { ProviderKind } from './types.js';

export interface AiSettings {
  creative: string;
  precise: string;
  maxTokens: number;
}
export const defaultSettings = (kind: ProviderKind): AiSettings =>
  kind === 'anthropic'
    ? { creative: 'claude-opus-5-5', precise: 'claude-opus-5-5', maxTokens: 64000 }
    : { creative: '', precise: '', maxTokens: 4096 };

const key = (kind: ProviderKind) => 'ai.settings.' + kind;
export function loadSettings(kind: ProviderKind): AiSettings {
  try {
    return { ...defaultSettings(kind), ...JSON.parse(localStorage.getItem(key(kind)) ?? '{}') };
  } catch {
    return defaultSettings(kind);
  }
}
export function storeSettings(kind: ProviderKind, s: AiSettings): void {
  localStorage.setItem(key(kind), JSON.stringify(s));
}
```

Add both to `src/index.ts`.

- [ ] **Step 4: Run all `ai` tests and typecheck**

Run: `pnpm --filter @worldstack/ai test && pnpm --filter @worldstack/ai typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): world prompt and model settings"
```

---

### Task 11: Desktop provider bridge (Rust)

**Files:**
- Create: `apps/desktop/src-tauri/src/ai.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs`

- [ ] **Step 1: Write `ai.rs`**

```rust
// apps/desktop/src-tauri/src/ai.rs
use serde_json::{json, Value as V};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};

/// Running requests by id, so the webview can stop one.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<String, Box<dyn Fn() + Send>>>);

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("WorldStack", "ai-provider").map_err(|e| e.to_string())
}
fn saved() -> Option<V> {
    serde_json::from_str(&entry().ok()?.get_password().ok()?).ok()
}
/// https anywhere; plain http only to this computer (Ollama, LM Studio).
fn endpoint(base: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(base).map_err(|_| "invalid endpoint")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && local)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid endpoint".into());
    }
    Ok(url)
}

#[tauri::command]
pub fn ai_configure(kind: String, base: String, key: Option<String>) -> Result<(), String> {
    if kind != "anthropic" && kind != "openai" {
        return Err("invalid provider".into());
    }
    endpoint(&base)?;
    // A key stays bound to the provider and endpoint it was entered for.
    let key = match key {
        Some(k) => k,
        None => saved()
            .filter(|c| c["kind"] == kind.as_str() && c["base"] == base.as_str())
            .and_then(|c| c["key"].as_str().map(String::from))
            .unwrap_or_default(),
    };
    entry()?
        .set_password(&json!({ "kind": kind, "base": base, "key": key }).to_string())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_status() -> V {
    saved().map_or(V::Null, |c| {
        json!({ "kind": c["kind"], "base": c["base"], "hasKey": c["key"].as_str().is_some_and(|k| !k.is_empty()) })
    })
}

#[tauri::command]
pub async fn ai_stream(jobs: State<'_, Jobs>, id: String, body: String, on: Channel<Vec<u8>>) -> Result<(), String> {
    let c = saved().ok_or("Set up the assistant in Settings first")?;
    let kind = c["kind"].as_str().unwrap_or_default().to_string();
    let key = c["key"].as_str().unwrap_or_default().to_string();
    let mut url = endpoint(c["base"].as_str().unwrap_or_default())?;
    let path = url.path().trim_end_matches('/').to_string()
        + if kind == "anthropic" { "/v1/messages" } else { "/chat/completions" };
    url.set_path(&path);
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.post(url).header("content-type", "application/json").body(body);
    if kind == "anthropic" {
        req = req
            .header("x-api-key", key)
            .header("anthropic-version", "2026-10-21")
            .header("anthropic-beta", "server-side-fallback-2026-07-01");
    } else if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let task = tauri::async_runtime::spawn(async move {
        let mut res = req.send().await.map_err(|_| "Could not reach the provider".to_string())?;
        if !res.status().is_success() {
            let status = res.status().as_u16();
            let text = res.text().await.unwrap_or_default();
            return Err(format!("Provider error {status}: {}", text.chars().take(600).collect::<String>()));
        }
        while let Some(chunk) = res.chunk().await.map_err(|_| "Connection lost".to_string())? {
            on.send(chunk.to_vec()).map_err(|e| e.to_string())?;
        }
        on.send(Vec::new()).map_err(|e| e.to_string()) // empty chunk: end of stream
    });
    let abort = task.inner().abort_handle();
    jobs.0.lock().unwrap().insert(id.clone(), Box::new(move || abort.abort()));
    let result = task.await;
    jobs.0.lock().unwrap().remove(&id);
    result.unwrap_or_else(|_| Err("Stopped".into()))
}

#[tauri::command]
pub fn ai_cancel(jobs: State<'_, Jobs>, id: String) {
    if let Some(stop) = jobs.0.lock().unwrap().remove(&id) {
        stop()
    }
}
```

If `tauri::async_runtime::JoinHandle::inner()` is not available in the installed Tauri version, add `tokio = { version = "1", features = ["rt"] }` to `Cargo.toml` and use `tokio::spawn` (Tauri runs on Tokio).

- [ ] **Step 2: Register** in `main.rs`

Add `mod ai;`, `.manage(ai::Jobs::default())` next to the existing `.manage(...)`, and add `ai::ai_configure, ai::ai_status, ai::ai_stream, ai::ai_cancel` to `generate_handler!`.

- [ ] **Step 3: Build**

Run: `cd apps/desktop/src-tauri && cargo check`
Expected: compiles without errors.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src-tauri
git commit -m "feat(desktop): AI provider bridge with keychain-held keys"
```

---

### Task 12: Desktop MCP relay (Rust)

**Files:**
- Create: `apps/desktop/src-tauri/src/mcp.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs`, `apps/desktop/src-tauri/Cargo.toml`

- [ ] **Step 1: Dependency**

Add to `[dependencies]` in `Cargo.toml`:

```toml
tiny_http = "0.12"
```

- [ ] **Step 2: Write `mcp.rs`**

```rust
// apps/desktop/src-tauri/src/mcp.rs
use std::{
    collections::HashMap,
    io::Read,
    sync::{atomic::{AtomicU64, Ordering}, mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{Emitter, State, WebviewWindow};

#[derive(Default)]
pub struct Mcp {
    server: Mutex<Option<Arc<tiny_http::Server>>>,
    waiting: Arc<Mutex<HashMap<u64, mpsc::Sender<String>>>>,
}

fn reply(req: tiny_http::Request, status: u16, body: String) {
    let json = tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap();
    let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(status).with_header(json));
}

/// Serves http://127.0.0.1:<port>/mcp and hands each request body to this window's webview.
#[tauri::command]
pub fn mcp_start(window: WebviewWindow, state: State<'_, Mcp>, port: u16, token: String) -> Result<(), String> {
    if token.len() < 32 || port < 1024 {
        return Err("invalid MCP settings".into());
    }
    let server = Arc::new(
        tiny_http::Server::http(("127.0.0.1", port)).map_err(|e| format!("Port {port} is not available: {e}"))?,
    );
    if let Some(old) = state.server.lock().unwrap().replace(server.clone()) {
        old.unblock();
    }
    let waiting = state.waiting.clone();
    let next = AtomicU64::new(0);
    thread::spawn(move || {
        for mut req in server.incoming_requests() {
            let header = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_owned());
            let (origin, auth) = (header("Origin"), header("Authorization"));
            if req.url() != "/mcp" {
                reply(req, 404, String::new());
                continue;
            }
            // Browsers always send Origin and MCP clients don't: refusing it keeps web pages out (DNS rebinding).
            if origin.is_some() {
                reply(req, 403, String::new());
                continue;
            }
            if auth.as_deref() != Some(format!("Bearer {token}").as_str()) {
                reply(req, 401, String::new());
                continue;
            }
            if *req.method() != tiny_http::Method::Post {
                reply(req, 405, String::new());
                continue;
            }
            let mut body = String::new();
            if req.as_reader().take(1 << 20).read_to_string(&mut body).is_err() {
                reply(req, 400, String::new());
                continue;
            }
            let id = next.fetch_add(1, Ordering::Relaxed);
            let (tx, rx) = mpsc::channel();
            waiting.lock().unwrap().insert(id, tx);
            let sent = window.emit_to(window.label(), "mcp", serde_json::json!({ "id": id, "body": body }));
            let answer = sent.ok().and_then(|_| rx.recv_timeout(Duration::from_secs(120)).ok());
            waiting.lock().unwrap().remove(&id);
            match answer {
                Some(a) if a.is_empty() => reply(req, 202, a),
                Some(a) => reply(req, 200, a),
                None => reply(req, 504, String::new()),
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn mcp_reply(state: State<'_, Mcp>, id: u64, body: String) {
    if let Some(tx) = state.waiting.lock().unwrap().remove(&id) {
        let _ = tx.send(body);
    }
}

#[tauri::command]
pub fn mcp_stop(state: State<'_, Mcp>) {
    if let Some(server) = state.server.lock().unwrap().take() {
        server.unblock();
    }
}
```

- [ ] **Step 3: Register** in `main.rs`: `mod mcp;`, `.manage(mcp::Mcp::default())`, and `mcp::mcp_start, mcp::mcp_reply, mcp::mcp_stop` in `generate_handler!`.

- [ ] **Step 4: Build**

Run: `cd apps/desktop/src-tauri && cargo check`
Expected: compiles. If `emit_to(window.label(), …)` does not accept a `&str` target, use `tauri::EventTarget::webview_window(window.label())`.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri
git commit -m "feat(desktop): localhost MCP relay with bearer token"
```

---

### Task 13: Shell ports

**Files:**
- Modify: `apps/desktop/src/main.tsx`, `apps/desktop/package.json`, `packages/ui/src/index.tsx`, `packages/ui/package.json`, `packages/ui/src/workspace.tsx` (Props and Context only)

- [ ] **Step 1: Dependencies**

Add `"@worldstack/ai": "workspace:*"` to the `dependencies` of `packages/ui/package.json` and `apps/desktop/package.json`. Run `pnpm install`.

- [ ] **Step 2: Ports in `apps/desktop/src/main.tsx`**

Add imports:

```ts
import { Channel } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { AiPort, McpPort } from '@worldstack/ai';
```

Extend the `Window` declaration with `testAi?: AiPort;`. Then, before `createRoot`:

```ts
const ai: AiPort | undefined = !isTauri()
  ? window.testAi
  : {
      status: () => invoke('ai_status'),
      configure: (kind, base, key) => invoke('ai_configure', { kind, base, key: key ?? null }),
      async stream(body, onChunk, signal) {
        const id = crypto.randomUUID();
        let ended!: () => void;
        const done = new Promise<void>((resolve) => (ended = resolve));
        const on = new Channel<number[]>();
        // Rust sends an empty chunk last; channel messages may arrive after the command returns.
        on.onmessage = (bytes) => (bytes.length ? onChunk(new Uint8Array(bytes)) : ended());
        const stop = () => void invoke('ai_cancel', { id });
        signal.addEventListener('abort', stop, { once: true });
        try {
          await invoke('ai_stream', { id, body, on });
          await done;
        } finally {
          signal.removeEventListener('abort', stop);
        }
        signal.throwIfAborted();
      },
    };
const mcp: McpPort | undefined = !isTauri()
  ? undefined
  : {
      async start(port, token, handle) {
        const off = await getCurrentWebviewWindow().listen<{ id: number; body: string }>('mcp', async ({ payload }) => {
          let body = '';
          try {
            body = (await handle(payload.body)) ?? '';
          } catch {
            body = JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
          }
          await invoke('mcp_reply', { id: payload.id, body });
        });
        try {
          await invoke('mcp_start', { port, token });
        } catch (e) {
          off();
          throw e;
        }
        return async () => {
          off();
          await invoke('mcp_stop');
        };
      },
    };
```

Pass them: `<App {...{ platform, choose, onClose, keychain, send, ai, mcp }} />`.

- [ ] **Step 3: Thread them through the UI**

In `packages/ui/src/index.tsx`, add `ai?: AiPort; mcp?: McpPort;` to `Shell`, destructure them in `App`, and pass `ai={ai} mcp={mcp}` to `<Workspace>`. In `workspace.tsx`, add `ai: AiPort | undefined; mcp: McpPort | undefined;` to `Props` (import the types from `@worldstack/ai`). `Context extends Props`, so every component with `ctx` sees them.

- [ ] **Step 4: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop packages/ui pnpm-lock.yaml
git commit -m "feat(desktop): AI and MCP ports for the webview"
```

---

### Task 14: Assistant panel, proposals and settings

**Files:**
- Create: `packages/ui/src/assistant.tsx`
- Modify: `packages/ui/src/workspace.tsx`, `packages/ui/src/style.css`

- [ ] **Step 1: Create `assistant.tsx`**

```tsx
// packages/ui/src/assistant.tsx
import { useEffect, useRef, useState } from 'react';
import * as C from '@worldstack/core';
import {
  applyProposal, dropProposal, handleMcp, listProposals, loadSettings, previewProposal, providerChat, runAgent,
  saveProposal, storeSettings, worldPrompt, worldTools, type Extension, type Message, type Preview, type Proposal,
  type ProviderKind, type ProviderStatus, type Tool,
} from '@worldstack/ai';
import { Icon } from './icon.js';
import type { Context } from './workspace.js';

type Line = { kind: 'user' | 'assistant' | 'tool' | 'note'; text: string };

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

/** Renders [[Name]] as entity links. */
function Rich({ ctx, text }: { ctx: Context; text: string }) {
  const parts = text.split(/\[\[([^\]]+)\]\]/g);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const target = ctx.entries.find((e) => e.name === part);
        return target ? (
          <button key={i} className="link" onClick={() => ctx.visit(target.id)}>{part}</button>
        ) : (
          part
        );
      })}
    </>
  );
}

const describe = (name: string, input: unknown) => {
  const i = (input ?? {}) as Record<string, unknown>;
  return `${name.replace(/_/g, ' ')}${i.query ? ': ' + String(i.query) : i.id ? ': ' + String(i.id) : ''}`;
};

export function Assistant({ ctx, close, extend, focusRef }: {
  ctx: Context;
  close: () => void;
  extend?: Extension;
  focusRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const { ai, world, run } = ctx;
  const [tab, setTab] = useState<'Chat' | 'Proposals'>('Chat');
  const [status, setStatus] = useState<ProviderStatus | null>();
  const [lines, setLines] = useState<Line[]>([]);
  const [history, setHistory] = useState<Message[]>([]);
  const [busy, setBusy] = useState<AbortController>();
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const refresh = () => run(async () => setProposals(await listProposals(world)));
  useEffect(() => {
    if (ai) run(async () => setStatus(await ai.status()));
    refresh();
  }, [ai, world]);

  function send(text: string) {
    if (!ai || !status || busy || !text.trim()) return;
    const settings = loadSettings(status.kind);
    const abort = new AbortController();
    setBusy(abort);
    const messages: Message[] = [...history, { role: 'user', parts: [{ type: 'text', text }] }];
    setLines((l) => [...l, { kind: 'user', text }, { kind: 'assistant', text: '' }]);
    const append = (t: string) => setLines((l) => {
      const last = l[l.length - 1]!;
      return last.kind === 'assistant' ? [...l.slice(0, -1), { ...last, text: last.text + t }] : [...l, { kind: 'assistant', text: t }];
    });
    const meta = C.getWorldMeta(world.index);
    run(async () => {
      try {
        const result = await runAgent({
          chat: providerChat(ai, status.kind),
          system: worldPrompt({
            world: meta.name,
            ...(ctx.now && { date: C.mirrorContext(world.index).dateText(ctx.now) }),
            canPropose: ctx.can(),
            ...(extend && { extra: extend.prompt }),
          }),
          tools: [...toolsFor(ctx, 'chat', refresh), ...(extend?.tools ?? [])],
          messages,
          model: settings.precise,
          task: 'precise',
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
        <button title="New conversation" onClick={() => { setLines([]); setHistory([]); }}>New</button>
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
              {lines.filter((l) => l.text).map((l, i) => (
                <p key={i} className={l.kind}>{l.kind === 'assistant' ? <Rich ctx={ctx} text={l.text} /> : l.text}</p>
              ))}
            </div>
            <form onSubmit={(e) => {
              e.preventDefault();
              const box = e.currentTarget.elements.namedItem('ask') as HTMLTextAreaElement;
              send(box.value);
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
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              {busy ? <button type="button" onClick={() => busy.abort()}>Stop</button> : <button className="primary">Send</button>}
            </form>
          </>
        )
      ) : (
        <Proposals ctx={ctx} proposals={proposals} refresh={refresh} />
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
      <McpSettings ctx={ctx} />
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
        handleMcp(body, [...toolsFor(live.current, 'mcp'), ...(extend?.tools ?? [])], { name: 'WorldStack', version: '0.1.0' }));
      if (cancelled) await s();
      else stop = s;
    });
    return () => {
      cancelled = true;
      void stop?.();
    };
  }, [ctx.world, ctx.mcp, version]);
}
```

- [ ] **Step 2: Wire into `workspace.tsx`**

1. Import: `import { Assistant, AssistantSettings, useMcp } from './assistant.js';`
2. State next to the other `useState` calls: `const [assistant, showAssistant] = useState(false);` and `const askBox = useRef<HTMLTextAreaElement>(null);`
3. After the `ctx` object is built, call `useMcp(ctx);`.
4. Keyboard: in the existing global key handler (the one handling `Ctrl K` for search), add `Ctrl+Space`: `showAssistant(true)` and focus `askBox.current` on the next frame (`requestAnimationFrame(() => askBox.current?.focus())`). If there is no global handler, add a `keydown` listener in a `useEffect` on `window`.
5. In the navigator header, next to the sidebar button: `<button title="Assistant (Ctrl Space)" aria-pressed={assistant} onClick={() => showAssistant(!assistant)}><Icon name="sticky-note" /></button>`.
6. Render, just before the drawer section: `{assistant && <Assistant ctx={ctx} close={() => showAssistant(false)} focusRef={askBox} />}`.
7. Panels: add `{panel === 'Assistant' && <AssistantSettings ctx={ctx} />}` next to the other panel bodies, and a way to open it: in the World settings panel's button row add `<button onClick={() => setPanel('Assistant')}>Assistant</button>`.

- [ ] **Step 3: Styles** (append to `style.css`)

```css
.assistant {
  top: 16px;
  right: 16px;
  bottom: 16px;
  width: min(420px, calc(100vw - 32px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  z-index: 3;
}
.assistant .log {
  flex: 1;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.assistant .log p { margin: 0; white-space: pre-wrap; }
.assistant .log .user { align-self: flex-end; background: var(--surface); padding: 6px 10px; border-radius: 8px; }
.assistant .log .tool, .assistant .log .note { font-size: 12px; color: var(--muted, var(--ink)); opacity: 0.8; }
.assistant form { display: flex; gap: 6px; align-items: flex-end; }
.assistant textarea { flex: 1; min-height: 3em; max-height: 12em; resize: vertical; }
.assistant .link { padding: 0; border: 0; background: none; color: var(--gold); text-decoration: underline; }
.assistant .proposal { border-top: 1px solid var(--border); padding: 8px 0; }
.assistant .proposal pre { white-space: pre-wrap; max-height: 16em; overflow: auto; font-size: 12px; }
.assistant .proposal .add { color: #3f8a4a; }
.assistant .proposal .del { color: #a3392f; }
```

- [ ] **Step 4: Typecheck and manual check**

Run: `pnpm typecheck`, then `pnpm --filter @worldstack/desktop desktop`. In the app: Settings → Assistant, choose Anthropic, paste a key, save. Open a world, press Ctrl+Space, ask "Who is in this world?" and confirm tool lines and a streamed answer appear. Ask it to give an existing character a title and confirm a proposal appears; Accept it and check the field. Turn on MCP, run the printed `claude mcp add …` command, and from Claude Code ask it to list your entities.

- [ ] **Step 5: Commit**

```bash
git add packages/ui
git commit -m "feat(ui): assistant panel, proposal review and settings"
```

---

### Task 15: End-to-end test with a fake provider

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`

- [ ] **Step 1: Expose a fake provider** near the other `page.exposeFunction` calls at the top of the test:

```ts
    let replies: string[] = [];
    await page.exposeFunction('testAiNext', () => replies.shift() ?? 'data: [DONE]\n\n');
    await page.addInitScript(() => {
      (window as any).testAi = {
        status: async () => ({ kind: 'openai', base: 'http://localhost:1/v1', hasKey: false }),
        configure: async () => {},
        async stream(_body: string, onChunk: (b: Uint8Array) => void) {
          onChunk(new TextEncoder().encode(await (window as any).testAiNext()));
        },
      };
    });
```

`addInitScript` must run before the first `page.goto`; place it before navigation.

- [ ] **Step 2: Add the steps** before the final `Close world`:

```ts
    const sse = (...chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_entities', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'You have [[Aria]].' }, finish_reason: 'stop' }] }),
    ];
    await page.keyboard.press('Control+Space');
    await page.getByLabel('Ask the assistant').fill('Who is here?');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .tool')).toContainText('list entities');
    await expect(page.locator('.assistant .log')).toContainText('You have Aria.');
    await page.locator('.assistant .link', { hasText: 'Aria' }).click();
    await expect(page.getByLabel('Entity title')).toHaveValue('Aria');
```

Use an entity name the test created earlier (`Aria` exists by this point in `editor.spec.ts`; adjust if not).

- [ ] **Step 3: Run**

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: PASS with no page errors.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/test/editor.spec.ts
git commit -m "test(desktop): assistant end to end with a fake provider"
```

---

### Task 16: Documentation

**Files:**
- Modify: `apps/desktop/README.md`, `docs/HANDOFF.md`

- [ ] **Step 1: README section** after "Battle maps":

```markdown
## Assistant

Open **Settings → World → Assistant** and choose a provider: Anthropic, OpenAI, or a local server such as Ollama (`http://localhost:11434/v1`) or LM Studio (`http://localhost:1234/v1`). The API key is kept in your system keychain and never leaves the desktop process except in requests to the endpoint you entered; changing the provider or endpoint asks for the key again. The assistant is off until configured.

Press **Ctrl+Space** or the assistant button to ask about your world. It searches and reads your entities and their dated history before answering, and links the entities it names. It cannot change anything: when you ask for changes it sends proposals to the **Proposals** tab, where each shows a diff. If the entity changed since, the diff shows the merged result. Proposals are kept on this computer only. Players' assistants can read but not propose.

To use another AI app instead, turn on **Use your own AI app (MCP)** for the world. WorldStack then serves the same tools at `http://127.0.0.1:<port>/mcp` while the world is open, protected by the token shown. Requests from web pages are refused.
```

- [ ] **Step 2: HANDOFF** — set the Plan 8 row to say 8a is implemented and link this plan; update test counts from `pnpm test`.

- [ ] **Step 3: Graph** — run `graphify update .` (skip if not installed).

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/README.md docs/HANDOFF.md
git commit -m "docs: assistant usage (plan 8a)"
```

---

## Self-review notes

- Spec coverage (Plan 8 design, 8a): providers (Anthropic, OpenAI, compatible, Ollama, LM Studio) — Tasks 3–4, 11; key in keychain and out of the webview — Task 11; agent loop with step limit and abort — Task 5; world tools including `timeline` — Task 8; proposals with stale detection — Task 7; chat UI and proposals tab — Task 14; MCP server, per world, off by default — Tasks 9, 12, 14; errors as chat lines — Task 14.
- Recorded deviations: local proposal storage; no `temperature` for Anthropic; quick-ask is the panel opened with Ctrl+Space.
- Names used across tasks: `Part`, `Message`, `Tool`, `Turn`, `Chat`, `AiPort`, `McpPort`, `sseParser`, `anthropic`, `openai`, `providerChat`, `runAgent`, `lineDiff`, `Proposal`, `previewProposal`, `applyProposal`, `listProposals`, `saveProposal`, `dropProposal`, `worldTools`, `handleMcp`, `worldPrompt`, `loadSettings`, `storeSettings`, `Assistant`, `AssistantSettings`, `useMcp`, `toolsFor`, `Extension`, `listLocal`, `putLocal`, `deleteLocal`.
- `Extension` is the hook 8b and 8c use to add tools and prompt text without changing this panel.
