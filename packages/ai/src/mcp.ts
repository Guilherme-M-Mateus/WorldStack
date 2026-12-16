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
        const output = await tool.run(params.arguments ?? {});
        const { text, images } = typeof output === 'string' ? { text: output, images: [] } : output;
        const content = [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType }))];
        return result(id, { content, isError: false });
      } catch (e) {
        return result(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      return error(id, -32601, 'Method not found');
  }
}
