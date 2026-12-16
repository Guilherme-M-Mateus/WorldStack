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
