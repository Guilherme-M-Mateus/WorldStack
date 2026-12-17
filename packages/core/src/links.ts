import { mapFeatures } from './maps.js';
import * as Y from 'yjs';
import { entityBody, entityMeta } from './entity.js';
import { blockRange } from './blocks.js';
import { anchorsOf, isTimeline, rangeOf } from './time.js';
import { getType } from './types.js';

/** Entity ids mentioned anywhere in a rich-text fragment, without duplicates. */
export function mentions(body: Y.XmlFragment): string[] {
  const out = new Set<string>();
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'mention') {
        const t = child.getAttribute('entityId');
        if (typeof t === 'string') out.add(t);
      }
      walk(child);
    }
  };
  walk(body);
  return [...out];
}

/** Every entity this one points at: `link` field values plus body mentions and map pins. Backlinks are derived from this by storage. */
export function extractLinks(index: Y.Doc, doc: Y.Doc): string[] {
  const { id, typeId } = entityMeta(doc);
  const out = new Set<string>();
  const values = doc.getMap<unknown>('fields');
  for (const f of getType(index, typeId)?.fields ?? []) {
    if (f.kind !== 'link') continue;
    const v = values.get(f.id);
    // backlinks span all time, so every entry of a timeline counts
    const lists = isTimeline(v) ? v.timeline.map((e) => e.value) : [v];
    for (const list of lists) if (Array.isArray(list)) for (const t of list) if (typeof t === 'string') out.add(t);
  }
  for (const t of mentions(entityBody(doc))) out.add(t);
  for (const [, pin] of mapFeatures(doc)) if ('entityId' in pin) out.add(pin.entityId);
  out.delete(id);
  return [...out];
}

/** Where an entity is anchored to an event: its existence, a field's timeline entry, or a dated body block. */
export interface Anchor {
  event: string;
  where: 'exists' | 'block' | { field: string };
}

/**
 * Every event this entity's facts are anchored to, so an Event page can list the changes it caused. GM-only fields
 * are included: whoever shows these to players (the server's causedBy) must filter them out.
 */
export function extractAnchors(index: Y.Doc, doc: Y.Doc): Anchor[] {
  const { typeId, exists } = entityMeta(doc);
  const out: Anchor[] = anchorsOf(exists).map((event) => ({ event, where: 'exists' as const }));
  const values = doc.getMap<unknown>('fields');
  for (const f of getType(index, typeId)?.fields ?? []) {
    const v = values.get(f.id);
    if (!isTimeline(v)) continue;
    for (const e of v.timeline) for (const event of anchorsOf(rangeOf(e))) out.push({ event, where: { field: f.id } });
  }
  for (const b of entityBody(doc).toArray()) {
    if (b instanceof Y.XmlElement) for (const event of anchorsOf(blockRange(b))) out.push({ event, where: 'block' });
  }
  // a change recorded at an event anchors both the old value's end and the new value's start: list it once
  const seen = new Set<string>();
  return out.filter((a) => {
    const key = JSON.stringify(a);
    return !seen.has(key) && !!seen.add(key);
  });
}
