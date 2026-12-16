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

it('keeps pasted images inline and collects tool images once after all tool messages', () => {
  const png = { type: 'image', mediaType: 'image/png', data: 'YQ==' } as const;
  const jpeg = { type: 'image', mediaType: 'image/jpeg', data: 'Yg==' } as const;
  const a = { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } };
  const b = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,Yg==' } };
  const text = { type: 'text', text: 'compare' } as const;
  expect(openai.body({ ...request, messages: [
    { role: 'user', parts: [jpeg, text, png] },
    { role: 'user', parts: [
      { type: 'tool_result', id: '1', content: 'one', isError: false, images: [png] },
      { type: 'tool_result', id: '2', content: 'two', isError: false, images: [jpeg] },
      { type: 'tool_result', id: '3', content: 'three', isError: false },
    ] },
  ] })).toMatchObject({ messages: [
    { role: 'system', content: request.system },
    { role: 'user', content: [b, text, a] },
    { role: 'tool', tool_call_id: '1', content: 'one' },
    { role: 'tool', tool_call_id: '2', content: 'two' },
    { role: 'tool', tool_call_id: '3', content: 'three' },
    { role: 'user', content: [{ type: 'text', text: 'Images from the tool results above, in order.' }, a, b] },
  ] });
});

it('separates the text blocks of a user turn', () => {
  const body = openai.body({ ...request, messages: [{ role: 'user', parts: [{ type: 'text', text: 'What is this?' }, { type: 'text', text: '[image omitted]' }] }] }) as { messages: { content: unknown }[] };
  expect(body.messages[1]!.content).toBe('What is this?\n\n[image omitted]');
});
