// packages/ai/src/anthropic.ts
import type { SseEvent } from './sse.js';
import type { ChatRequest, ImagePart, Message, Stop, Turn } from './types.js';

export interface Adapter {
  body(req: ChatRequest): unknown;
  reader(onText: (text: string) => void): { push(e: SseEvent): void; turn(): Turn };
}

function imageBlock(image: ImagePart) {
  return { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } };
}

function content(m: Message): unknown[] {
  if (m.raw?.kind === 'anthropic') return m.raw.blocks;
  return m.parts.flatMap((p): unknown[] => {
    if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : [];
    if (p.type === 'image') return [imageBlock(p)];
    if (p.type === 'tool_call') return [{ type: 'tool_use', id: p.id, name: p.name, input: p.input }];
    const content = p.images?.length ? [{ type: 'text', text: p.content }, ...p.images.map(imageBlock)] : p.content;
    return [{ type: 'tool_result', tool_use_id: p.id, content, is_error: p.isError }];
  });
}

const STOPS: Record<string, Stop> = { tool_use: 'tool', max_tokens: 'length', refusal: 'refusal' };

export const anthropic: Adapter = {
  body(req) {
    return {
      model: req.model,
      max_tokens: req.maxTokens,
      stream: true,
      system: req.system,
      // API version 2026-10-21 rejects temperature; effort is the per-task control.
      output_config: { effort: req.task === 'creative' ? 'high' : 'medium' },
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema, eager_input_streaming: true })),
      messages: req.messages.map((m) => ({ role: m.role, content: content(m) })),
    };
  },
  reader(onText) {
    const blocks = new Map<number, Record<string, unknown>>();
    const json = new Map<number, string>();
    let stop: Stop = 'end';
    return {
      push({ data }) {
        const d = JSON.parse(data);
        switch (d.type) {
          case 'content_block_start':
            blocks.set(d.index, { ...d.content_block });
            break;
          case 'content_block_delta': {
            const b = blocks.get(d.index);
            if (!b) break;
            const delta = d.delta;
            if (delta.type === 'text_delta') {
              b.text = String(b.text ?? '') + delta.text;
              onText(delta.text);
            } else if (delta.type === 'thinking_delta') b.thinking = String(b.thinking ?? '') + delta.thinking;
            else if (delta.type === 'signature_delta') b.signature = delta.signature;
            else if (delta.type === 'input_json_delta') json.set(d.index, (json.get(d.index) ?? '') + delta.partial_json);
            break;
          }
          case 'message_delta':
            if (d.delta?.stop_reason) stop = STOPS[d.delta.stop_reason] ?? 'end';
            break;
          case 'error':
            throw new Error(d.error?.message ?? 'Provider error');
        }
      },
      turn() {
        const ordered = [...blocks.entries()].sort(([a], [b]) => a - b);
        for (const [i, b] of ordered) {
          if (b.type !== 'tool_use' || !json.has(i)) continue;
          try {
            b.input = JSON.parse(json.get(i)!);
          } catch {
            b.input = { invalidJson: json.get(i) }; // the tool rejects it and the model retries
          }
        }
        const list = ordered.map(([, b]) => b);
        return {
          text: list.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join(''),
          calls: list.filter((b) => b.type === 'tool_use').map((b) => ({ id: String(b.id), name: String(b.name), input: b.input })),
          stop,
          raw: { kind: 'anthropic', blocks: list },
        };
      },
    };
  },
};
