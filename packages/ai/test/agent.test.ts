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
