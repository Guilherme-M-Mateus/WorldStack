// packages/ai/src/types.ts
import type { BattleGrid, Climate, Edit, TerrainBase } from '@worldstack/core';
import type { Db } from '@worldstack/storage';

export type ProviderKind = 'anthropic' | 'openai';
export type TaskClass = 'creative' | 'precise';

export type ImagePart = { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string /* base64, no data: prefix */ };
export type ToolOutput = { text: string; images: ImagePart[] };

export type RenderRequest =
  | ({ kind: 'map'; pins: { x: number; y: number; name?: string }[]; region?: { x0: number; y0: number; x1: number; y1: number };
      shapes?: { territory?: true; type: 'Polygon' | 'LineString' | 'Label' | 'Fog'; points: [number, number][]; color: string; text?: string }[];
      /** Players cannot see under fog; the GM sees it tinted. */
      opaqueFog?: boolean }
    & ({ hash: string } | { terrain: { base: TerrainBase; edits: Edit[]; climate: Climate } }))
  | { kind: 'image'; hash: string }
  /** Numbered thumbnails from the asset bank, fetched from their source. */
  | { kind: 'sheet'; items: { url: string; label: string }[] }
  | { kind: 'battlemap'; hash: string; grid: BattleGrid | null; tokens: { x: number; y: number; cells: number; label: string; color: string; image?: string }[] };
export type Rendered = { image: ImagePart; width: number; height: number };
export interface ImagePort {
  render(req: RenderRequest, signal?: AbortSignal): Promise<Rendered>;
}

export type Part =
  | ImagePart
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; content: string; isError: boolean; images?: ImagePart[] };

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
  /** Returns text and optional images for the model. Throw to report an error the model can correct. */
  run(input: unknown, signal?: AbortSignal): Promise<string | ToolOutput>;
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

/** Implemented by the desktop shell: the shared rules database and GETs to https://api.open5e.com/v2/<path>. */
export interface RulesPort {
  open(): Promise<Db>;
  fetch(path: string): Promise<string>;
}
