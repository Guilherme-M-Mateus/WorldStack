import * as C from '@worldstack/core';
import * as Y from 'yjs';
import type { WorldStore } from './world-store.js';
import { searchableText } from './text.js';

export async function tableView(
  w: WorldStore,
  v: C.Audience,
  day = C.campaignDate(w.index)?.day,
  allowed = (_e: C.IndexEntry) => true,
) {
  const gm = C.manager(v) ? await w.named('gm-index') : undefined;
  const known = v.role === 'player' ? await w.named('known/' + v.userId) : undefined;
  const k = v.role === 'player' && known ? C.readKnown(known, v.userId) : undefined;
  const entries = C.visibleEntries(v, C.listEntries(w.index), gm ? C.listEntries(gm) : [], k);
  const index = new Y.Doc();
  Y.applyUpdate(index, Y.encodeStateAsUpdate(w.index));
  for (const e of entries) if (!C.getEntry(index, e.id)) C.putEntry(index, e);
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const e of C.listEntries(index)) if (!byId.has(e.id)) C.removeEntity(index, e.id);
  const resolve = C.resolver(index);
  const visible = (e: C.IndexEntry) =>
    allowed(e) && (day === undefined ? !!gm || !e.exists : C.existsAt(e, day, resolve));
  function clone(d: Y.Doc) {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(d));
    return copy;
  }
  async function doc(id: string, detached = false) {
    const e = byId.get(id);
    if (!e) throw Error('Unavailable entity');
    if (C.getEntry(w.index, id) || (gm && C.getEntry(gm, id)))
      return detached ? w.withEntity(id, clone) : w.entity(id);
    const s = k?.snippets.find((x) => x.entityId === id && x.kind === 'entity');
    if (!s?.body) throw Error('Incomplete snapshot');
    const d = new Y.Doc();
    for (const [key, x] of Object.entries(e)) d.getMap('meta').set(key, x);
    for (const [key, x] of Object.entries(s.value as Record<string, unknown>)) d.getMap('fields').set(key, x);
    C.appendRich(C.entityBody(d), s.body);
    return d;
  }
  async function projected(id: string, atDate = true) {
    const copy = await doc(id, true);
    const g = gm ? await w.named('entity/' + id + '/gm') : undefined;
    const page = C.visiblePage(v, id, C.getFieldValues(copy), g ? C.getFieldValues(g) : {}, k);
    for (const [key, x] of Object.entries(page.fields)) copy.getMap('fields').set(key, x);
    if (byId.get(id)?.typeId === C.MAP_TYPE) {
      const map = copy.getMap('map');
      const visible = C.mapFeatures(copy, g, known);
      for (const [key, feature] of map) if (C.isMapFeature(key, feature) && !visible.has(key)) map.delete(key);
      for (const [key, feature] of visible) if (!map.has(key)) map.set(key, feature);
    }
    if (g) C.appendRich(C.entityBody(copy), C.entityBody(g));
    for (const s of page.snippets) if (s.kind === 'text' && s.body) C.appendRich(C.entityBody(copy), s.body);
    if (atDate && (!gm || day !== undefined)) {
      const body = C.entityBody(copy);
      const nodes = body.toArray();
      for (let i = nodes.length - 1; i >= 0; i--) {
        const block = nodes[i];
        const range = block instanceof Y.XmlElement && C.blockRange(block);
        if (range && (day === undefined || !C.inRange(range, day, resolve))) body.delete(i, 1);
      }
      for (const [key, x] of Object.entries(page.fields))
        if (C.isTimeline(x)) copy.getMap('fields').set(key, day === undefined ? null : C.valueAt(x, day, resolve));
    }
    return copy;
  }
  async function backlinks(id: string) {
    const ids: string[] = [];
    for (const e of entries.filter(visible))
      if (C.extractLinks(index, await projected(e.id)).includes(id)) ids.push(e.id);
    return ids;
  }
  async function search(q: string, limit = 20) {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hits: { id: string; name: string; snippet: string }[] = [];
    if (!terms.length || limit <= 0) return hits;
    if (
      gm &&
      !C.listEntries(gm).length &&
      day === C.campaignDate(index)?.day &&
      entries.every(visible) &&
      !(await w.replicaNames()).some((r) => r.doc.endsWith('/gm')) &&
      !entries.some((e) => w.isOpenDocument('entity/' + e.id + '/gm'))
    )
      return (await w.search(q, limit)).filter((hit) => C.getEntry(index, hit.id));
    for (const { id, name } of entries.filter(visible)) {
      const body = searchableText(index, await projected(id), day);
      const text = (name + ' ' + body).toLowerCase();
      if (terms.every((t) => text.includes(t))) hits.push({ id, name, snippet: body.slice(0, 160) });
      if (hits.length >= limit) break;
    }
    return hits;
  }
  return { index, entries, gm, k, known, doc, projected, backlinks, search };
}
export type TableView = Awaited<ReturnType<typeof tableView>>;
