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

it('preserves pasted image order and nests tool images after the result text', () => {
  const image = { type: 'image', mediaType: 'image/png', data: 'YQ==' } as const;
  const block = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } };
  const text = { type: 'text', text: 'map' } as const;
  expect(anthropic.body({ ...request, messages: [
    { role: 'user', parts: [image, text, image] },
    { role: 'user', parts: [{ type: 'tool_result', id: 'a', content: 'map', isError: false, images: [image] }] },
  ] })).toMatchObject({ messages: [
    { role: 'user', content: [block, text, block] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: [text, block] }] },
  ] });
});
