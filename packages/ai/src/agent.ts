// packages/ai/src/agent.ts
import { anthropic } from './anthropic.js';
import { openai } from './openai.js';
import { sseParser } from './sse.js';
import type { AiPort, Chat, ChatRequest, ImagePart, Message, Part, ProviderKind, Tool, ToolCall } from './types.js';

/** Tool results longer than this are cut; the model is told so. */
export const MAX_TOOL_RESULT = 20_000;
// Model turns per answer. A change set with pins and new entities can take a couple of dozen; the UI offers Continue after this.
export const MAX_STEPS = 30;
export const MAX_IMAGES = 20;
const OMITTED = '[image omitted: this model cannot read images]';

export function countImages(messages: Message[]): number {
  let count = 0;
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const p of m.parts) {
      if (p.type === 'image') count++;
      if (p.type === 'tool_result') count += p.images?.length ?? 0;
    }
  }
  return count;
}

function omitImages(m: Message): Message {
  if (m.role !== 'user') return m;
  const parts = m.parts.map((p): Part => {
    if (p.type === 'image') return { type: 'text', text: OMITTED };
    if (p.type !== 'tool_result' || !p.images?.length) return p;
    const { images, ...result } = p;
    return { ...result, content: p.content + ('\n' + OMITTED).repeat(images.length) };
  });
  return { ...m, parts };
}

async function shrinkImages(m: Message, shrink: NonNullable<AgentOptions['shrink']>): Promise<Message> {
  const parts: Part[] = [];
  for (const p of m.parts) {
    if (p.type === 'image') parts.push(await shrink(p));
    else if (p.type === 'tool_result' && p.images?.length) {
      const images: ImagePart[] = [];
      for (const image of p.images) images.push(await shrink(image));
      parts.push({ ...p, images });
    } else parts.push(p);
  }
  return { ...m, parts };
}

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
  vision?: boolean;
  onVisionRejected?: () => void;
  shrink?: (image: ImagePart) => Promise<ImagePart>;
  signal: AbortSignal;
  onText(text: string): void;
  onTool(call: ToolCall, result: { content: string; isError: boolean; images?: ImagePart[] }): void;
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
  // Once the provider rejects images, the rest of this run is text-only too.
  let blind = o.vision === false;
  const send = () => {
    o.signal.throwIfAborted();
    const history = blind ? messages.map(omitImages) : [...messages];
    return o.chat(
      { system: o.system, model: o.model, task: o.task, maxTokens: o.maxTokens, tools: specs, messages: history },
      o.signal,
      o.onText,
    );
  };
  for (let step = 0; step < (o.maxSteps ?? MAX_STEPS); step++) {
    let turn;
    try {
      turn = await send();
    } catch (e) {
      const latest = messages.at(-1);
      if (o.signal.aborted || blind || !latest || !countImages([latest])) throw e;
      const reason = e instanceof Error ? e.message : String(e);
      if (/\b4(00|22)\b/.test(reason) && /image|vision|multimodal|image_url/i.test(reason)) {
        messages[messages.length - 1] = omitImages(latest);
        blind = true;
        o.onVisionRejected?.();
      } else if (o.shrink && /\b413\b|too large|request_too_large/i.test(reason)) {
        messages[messages.length - 1] = await shrinkImages(latest, o.shrink);
      } else throw e;
      turn = await send();
    }
    const parts: Part[] = [];
    if (turn.text) parts.push({ type: 'text', text: turn.text });
    for (const c of turn.calls) parts.push({ type: 'tool_call', ...c });
    messages.push({ role: 'assistant', parts, ...(turn.raw && { raw: turn.raw }) });
    o.onTurn?.();
    if (turn.stop === 'refusal') return { messages, stop: 'refusal' };
    if (!turn.calls.length) return { messages, stop: turn.stop === 'length' ? 'length' : 'end' };
    const results: Part[] = [];
    let imageCount = countImages(messages);
    for (const call of turn.calls) {
      o.signal.throwIfAborted();
      let content: string;
      let images: ImagePart[] | undefined;
      let isError = false;
      try {
        const tool = tools.get(call.name);
        if (!tool) throw new Error(`No tool named ${call.name}`);
        const output = await tool.run(call.input, o.signal);
        content = typeof output === 'string' ? output : output.text;
        if (typeof output !== 'string' && output.images.length) {
          if (imageCount + output.images.length > MAX_IMAGES)
            throw new Error('This conversation already has 20 images. Start a new conversation to look at more.');
          images = output.images;
          imageCount += images.length;
        }
      } catch (e) {
        if (o.signal.aborted) throw e;
        content = e instanceof Error ? e.message : String(e);
        isError = true;
      }
      if (content.length > MAX_TOOL_RESULT) content = content.slice(0, MAX_TOOL_RESULT) + '\n…(cut; ask for less)';
      const result = { content, isError, ...(images && { images }) };
      o.onTool(call, result);
      results.push({ type: 'tool_result', id: call.id, ...result });
    }
    const message: Message = { role: 'user', parts: results };
    messages.push(blind ? omitImages(message) : message);
  }
  return { messages, stop: 'steps' };
}
