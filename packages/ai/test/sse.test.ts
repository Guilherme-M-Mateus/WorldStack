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
