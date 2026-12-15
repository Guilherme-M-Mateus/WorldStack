import * as Y from 'yjs';

/**
 * Whether applying `update` to `doc` would leave structs or deletions pending: a gap in some client's clock, or a
 * deletion of items the document doesn't have. Pending changes apply later, inside whoever's update fills the gap,
 * with that sender's rights and no check of their own. O(update): compares against the document's state vector.
 */
export function leavesPending(doc: Y.Doc, update: Uint8Array): boolean {
  const known = Y.decodeStateVector(Y.encodeStateVector(doc));
  const { structs, ds } = Y.decodeUpdate(update);
  // structs come grouped per client in clock order; each must start at or before what is known so far
  for (const struct of structs) {
    if (struct instanceof Y.Skip) return true; // a gap inside the update itself
    const { client, clock } = struct.id;
    const end = known.get(client) ?? 0;
    if (clock > end) return true;
    known.set(client, Math.max(end, clock + struct.length));
  }
  for (const [client, deletions] of ds.clients) {
    const end = known.get(client) ?? 0;
    if (deletions.some((d) => d.clock + d.len > end)) return true;
  }
  return false;
}
