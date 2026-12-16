import * as Y from 'yjs';
import { entityBody, entityMeta, getFieldValues, setField } from './entity.js';
import { getType } from './types.js';
import { SESSION_TYPE } from './templates.js';
import type { TypeDef } from './schema.js';
import { appendRich } from './reveals.js';

function key(t: TypeDef, label: string) {
  const f = t.fields.find((f) => f.label === label);
  if (!f) throw Error('Missing Session field ' + label);
  return f.id;
}
/** Highest live session number + 1. */
export function nextNumber(docs: Y.Doc[], t: TypeDef) {
  const id = key(t, 'Number');
  return docs.reduce((max, d) => {
    const n = getFieldValues(d)[id];
    return typeof n === 'number' && Number.isSafeInteger(n) ? Math.max(n, max) : max;
  }, 0) + 1;
}
export function seedSession(index: Y.Doc, d: Y.Doc, n: number, date: string) {
  const t = getType(index, SESSION_TYPE)!;
  setField(index, d, key(t, 'Number'), n);
  setField(index, d, key(t, 'Real date'), date);
}
export function insertNpc(scratch: Y.XmlFragment, id: string) {
  const p = new Y.XmlElement('paragraph'), mention = new Y.XmlElement('mention');
  mention.setAttribute('entityId', id);
  p.insert(0, [mention]);
  scratch.insert(scratch.length, [p]);
}
/** Scratch (with its mentions) becomes the public Recap; a journal heading records the session. */
export function endSession(index: Y.Doc, d: Y.Doc, g: Y.Doc, j: Y.Doc) {
  if (entityMeta(d).typeId !== SESSION_TYPE) throw Error('Open a session');
  const t = getType(index, SESSION_TYPE)!, fields = getFieldValues(d);
  const n = fields[key(t, 'Number')], date = fields[key(t, 'Real date')];
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw Error('Enter a session number and ISO real date');
  const heading = new Y.XmlElement<Record<string, any>>('heading');
  heading.setAttribute('level', 2);
  heading.insert(0, [new Y.XmlText('Session ' + n + ' · ' + date)]);
  const scratch = g.getXmlFragment('scratch');
  appendRich(entityBody(d), scratch);
  entityBody(j).insert(entityBody(j).length, [heading]);
  scratch.delete(0, scratch.length);
}
