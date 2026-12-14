import * as Y from 'yjs';
import {
  campaignDate, defaultCalendar, entityBody, entityMeta, formatDate, getFieldValues, getType, isTimeline, isWorldDate,
  resolver, valueAt, visibleBlocks,
} from '@worldstack/core';

/** Plain text of an XML node, blocks separated by newlines (for full-text search). Hooks have none. */
export function plainText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) {
    const delta = node.toDelta() as { insert?: unknown }[];
    return delta.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
  }
  if (!(node instanceof Y.XmlFragment)) return '';
  return node
    .toArray()
    .filter((child) => child instanceof Y.XmlText || child instanceof Y.XmlElement)
    .map(plainText)
    .join('\n');
}

/**
 * Everything searchable in an entity besides its name: text-like field values, dates (in the default calendar)
 * and the body — as they are at the campaign date. Without a campaign date, every dated value is included.
 * Entities that don't exist at the campaign date are still indexed: GMs search across all time. Without a default
 * calendar dates have no written form, so they aren't searchable until one is added.
 */
export function searchableText(index: Y.Doc, doc: Y.Doc): string {
  const values = getFieldValues(doc);
  const fields = getType(index, entityMeta(doc).typeId)?.fields ?? [];
  const day = campaignDate(index)?.day;
  const resolve = resolver(index);
  const cal = defaultCalendar(index);
  const parts: string[] = [];
  const add = (kind: string, v: unknown) => {
    if ((kind === 'text' || kind === 'select') && typeof v === 'string') parts.push(v);
    if (kind === 'list' && Array.isArray(v)) parts.push(v.join(', '));
    if (kind === 'date' && isWorldDate(v) && cal) parts.push(formatDate(cal, v));
  };
  for (const f of fields) {
    const v = values[f.id];
    if (day !== undefined) add(f.kind, valueAt(v, day, resolve));
    else if (isTimeline(v)) for (const e of v.timeline) add(f.kind, e.value);
    else add(f.kind, v);
  }
  const from = entityMeta(doc).exists?.from;
  if (cal && isWorldDate(from)) parts.push(formatDate(cal, from));
  if (day === undefined) parts.push(plainText(entityBody(doc)));
  else for (const b of visibleBlocks(doc, day, resolve)) parts.push(plainText(b));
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
