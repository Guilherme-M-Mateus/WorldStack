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

it('returns image content after the tool text', async () => {
  const view: Tool = {
    name: 'view', description: '', schema: {},
    run: async () => ({ text: 'map', images: [{ type: 'image', mediaType: 'image/png', data: 'YQ==' }] }),
  };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view' } });
  expect(JSON.parse((await handleMcp(body, [view], info))!).result).toEqual({
    content: [{ type: 'text', text: 'map' }, { type: 'image', data: 'YQ==', mimeType: 'image/png' }], isError: false,
  });
});
