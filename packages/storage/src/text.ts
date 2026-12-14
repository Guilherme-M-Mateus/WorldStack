import * as Y from 'yjs';
import { entityBody, entityMeta, getFieldValues, getType } from '@worldstack/core';

/** Plain text of an XML fragment, blocks separated by newlines (for full-text search). */
export function plainText(node: Y.XmlFragment | Y.XmlElement): string {
  const parts: string[] = [];
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      const delta = child.toDelta() as { insert?: unknown }[];
      parts.push(delta.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join(''));
    } else if (child instanceof Y.XmlElement) {
      parts.push(plainText(child));
    }
  }
  return parts.join('\n');
}

/** Everything searchable in an entity besides its name: text-like field values and the body. */
export function searchableText(index: Y.Doc, doc: Y.Doc): string {
  const values = getFieldValues(doc);
  const fields = getType(index, entityMeta(doc).typeId)?.fields ?? [];
  const parts: string[] = [];
  for (const f of fields) {
    const v = values[f.id];
    if ((f.kind === 'text' || f.kind === 'date' || f.kind === 'select') && typeof v === 'string') parts.push(v);
    if (f.kind === 'list' && Array.isArray(v)) parts.push(v.join(', '));
  }
  parts.push(plainText(entityBody(doc)));
  return parts.join('\n');
}

/** Turns user input into a safe FTS5 query: every word must match, as a prefix. */
export function ftsQuery(input: string): string | null {
  const terms = input
    .split(/\s+/)
    .map((t) => t.replace(/["\p{Cc}]/gu, ''))
    .filter(Boolean);
  return terms.length ? terms.map((t) => `"${t}"*`).join(' ') : null;
}
