import * as Y from 'yjs';
import { entityBody, entityMeta } from './entity.js';
import { getType } from './types.js';

/** Every entity this one points at: `link` field values plus body mentions. Backlinks are derived from this by storage. */
export function extractLinks(index: Y.Doc, doc: Y.Doc): string[] {
  const { id, typeId } = entityMeta(doc);
  const out = new Set<string>();
  const values = doc.getMap<unknown>('fields');
  for (const f of getType(index, typeId)?.fields ?? []) {
    if (f.kind !== 'link') continue;
    const v = values.get(f.id);
    if (Array.isArray(v)) for (const t of v) if (typeof t === 'string') out.add(t);
  }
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
  walk(entityBody(doc));
  out.delete(id);
  return [...out];
}
