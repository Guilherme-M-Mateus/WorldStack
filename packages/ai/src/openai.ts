// packages/ai/src/openai.ts
import type { Adapter } from './anthropic.js';
import type { ImagePart, Stop } from './types.js';

function imageUrl(image: ImagePart) {
  return { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } };
}

export const openai: Adapter = {
  body(req) {
    const messages: unknown[] = [{ role: 'system', content: req.system }];
    for (const m of req.messages) {
      // A user turn's text parts are separate blocks (the message, notes for omitted images).
      const text = m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(m.role === 'user' ? '\n\n' : '');
      if (m.role === 'assistant') {
        const calls = m.parts.flatMap((p) => (p.type === 'tool_call' ? [p] : []));
        messages.push({
          role: 'assistant',
          content: text || null,
          ...(calls.length && {
            tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })),
          }),
        });
        continue;
      }
      const images: ImagePart[] = [];
      for (const p of m.parts) {
        if (p.type !== 'tool_result') continue;
        messages.push({ role: 'tool', tool_call_id: p.id, content: p.isError ? 'Error: ' + p.content : p.content });
        if (p.images) images.push(...p.images);
      }
      if (images.length) {
        messages.push({
          role: 'user',
          content: [{ type: 'text', text: 'Images from the tool results above, in order.' }, ...images.map(imageUrl)],
        });
      }
      if (m.parts.some((p) => p.type === 'image')) {
        const content = m.parts.filter((p) => p.type === 'text' || p.type === 'image')
          .map((p) => p.type === 'image' ? imageUrl(p) : p);
        messages.push({ role: 'user', content });
      } else if (text) messages.push({ role: 'user', content: text });
    }
    return {
      model: req.model,
      stream: true,
      temperature: req.task === 'creative' ? 1 : 0.2,
      max_tokens: req.maxTokens,
      ...(req.tools.length && {
        tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
      }),
      messages,
    };
  },
  reader(onText) {
    let text = '';
    let stop: Stop = 'end';
    const calls = new Map<number, { id: string; name: string; args: string }>();
    return {
      push({ data }) {
        if (data === '[DONE]') return;
        const d = JSON.parse(data);
        if (d.error) throw new Error(d.error.message ?? 'Provider error');
        const choice = d.choices?.[0];
        if (!choice) return;
        const delta = choice.delta ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          onText(delta.content);
        }
        for (const t of delta.tool_calls ?? []) {
          const index: number = t.index ?? calls.size;
          const call = calls.get(index) ?? { id: '', name: '', args: '' };
          if (t.id) call.id = t.id;
          if (t.function?.name) call.name += t.function.name;
          if (t.function?.arguments) call.args += t.function.arguments;
          calls.set(index, call);
        }
        if (choice.finish_reason)
          stop = choice.finish_reason === 'tool_calls' ? 'tool' : choice.finish_reason === 'length' ? 'length' : 'end';
      },
      turn() {
        const list = [...calls.entries()].sort(([a], [b]) => a - b).map(([index, c]) => {
          let input: unknown;
          try {
            input = c.args ? JSON.parse(c.args) : {};
          } catch {
            input = { invalidJson: c.args };
          }
          return { id: c.id || `call_${index}`, name: c.name, input };
        });
        return { text, calls: list, stop: list.length ? 'tool' : stop };
      },
    };
  },
};
