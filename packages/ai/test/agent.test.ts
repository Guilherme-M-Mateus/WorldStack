// packages/ai/test/agent.test.ts
import { describe, expect, it } from 'vitest';
import { countImages, MAX_IMAGES, providerChat, runAgent } from '../src/agent.js';
import type { AiPort, Chat, ImagePart, Message, Tool, Turn } from '../src/types.js';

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

describe('agent images', () => {
  const image: ImagePart = { type: 'image', mediaType: 'image/png', data: 'YQ==' };
  const note = '[image omitted: this model cannot read images]';
  const latest: Message = { role: 'user', parts: [
    image, { type: 'tool_result', id: 'x', content: 'map', isError: false, images: [image, image] },
  ] };
  const done: Turn = { text: '', calls: [], stop: 'end' };
  const options = { ...base, messages: [latest], signal: new AbortController().signal, onText: () => {}, onTool: () => {} };

  it('counts earlier images and enforces the limit within a batch of tool calls', async () => {
    const view: Tool = { ...echo, run: async () => ({ text: 'map', images: [image] }) };
    const seen: unknown[] = [];
    const out = await runAgent({
      ...options, tools: [view], messages: [latest, { role: 'user', parts: Array(16).fill(image) }],
      chat: scripted([{ text: '', stop: 'tool', calls: ['1', '2'].map((id) => ({ id, name: 'echo', input: {} })) }, done]),
      onTool: (_, result) => seen.push(result),
    });
    expect(countImages(out.messages)).toBe(MAX_IMAGES);
    expect(seen).toEqual([
      { content: 'map', isError: false, images: [image] },
      { content: 'This conversation already has 20 images. Start a new conversation to look at more.', isError: true },
    ]);
    expect(out.messages[3]!.parts).toMatchObject(seen);
  });

  it('sends one omission per image when vision is off', async () => {
    await runAgent({ ...options, vision: false, chat: async ({ messages }) => {
      expect(messages[0]!.parts).toEqual([
        { type: 'text', text: note },
        { type: 'tool_result', id: 'x', content: ['map', note, note].join('\n'), isError: false },
      ]);
      return done;
    } });
    expect(countImages([latest])).toBe(3);
  });

  it.each(['400 unsupported image', '422 multimodal unsupported', '413'])('retries %s once', async (reason) => {
    const earlier: Message = { role: 'user', parts: [image] };
    const sent: Message[][] = [];
    let rejected = 0;
    const small = { ...image, data: 'Yg==' };
    const out = await runAgent({
      ...options, messages: [earlier, latest], onVisionRejected: () => rejected++, shrink: async () => small,
      chat: async ({ messages }) => {
        sent.push(messages);
        if (sent.length === 1) throw new Error(reason);
        return done;
      },
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual([earlier, latest]);
    // History stays as it was; after a rejection every image is sent as the note, earlier ones too.
    expect(out.messages[0]).toBe(earlier);
    if (reason === '413') expect(sent[1]![0]).toBe(earlier);
    else expect(sent[1]![0]!.parts).toEqual([{ type: 'text', text: note }]);
    expect(rejected).toBe(reason === '413' ? 0 : 1);
    expect(sent[1]![1]).toEqual(out.messages[1]);
    if (reason === '413') {
      expect(sent[1]![1]!.parts).toMatchObject([small, { images: [small, small] }]);
    } else {
      expect(countImages([sent[1]![1]!])).toBe(0);
      expect(sent[1]![1]!.parts[0]).toEqual({ type: 'text', text: note });
    }
  });

  it.each(['400 invalid model', '500 image', '413', '400 image'])('bounds retries for %s', async (reason) => {
    let calls = 0;
    await expect(runAgent({ ...options, chat: async () => {
      calls++;
      throw new Error(reason);
    } })).rejects.toThrow(reason);
    expect(calls).toBe(reason === '400 image' ? 2 : 1);
  });
});
