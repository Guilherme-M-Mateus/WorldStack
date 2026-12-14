import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { addType, createEntity, entityBody, extractLinks, setField } from '../src/index.js';
import type { TypeDef } from '../src/index.js';

let index: Y.Doc;
let person: TypeDef;
let place: TypeDef;
beforeEach(() => {
  index = new Y.Doc();
  place = addType(index, { name: 'Location', icon: '', color: '', fields: [] });
  person = addType(index, {
    name: 'Character', icon: '', color: '',
    fields: [
      { label: 'Home', kind: 'link', options: { allowedTypes: [] } }, // empty = any type
      { label: 'Allies', kind: 'link', options: { many: true } },
    ],
  });
});

const fid = (label: string) => person.fields.find((f) => f.label === label)!.id;

describe('extractLinks', () => {
  it('extracts links from link fields and body mentions, excluding itself', () => {
    const corin = createEntity(index, person.id, 'Corin').entry;
    const mara = createEntity(index, person.id, 'Mara').entry;
    const portSel = createEntity(index, place.id, 'Port Sel').entry;
    const { entry, doc } = createEntity(index, person.id, 'Aria');
    setField(index, doc, fid('Home'), [portSel.id]); // empty allowedTypes accepts any type
    setField(index, doc, fid('Allies'), [corin.id, entry.id]);
    const p = new Y.XmlElement('paragraph');
    const m = new Y.XmlElement('mention');
    m.setAttribute('entityId', portSel.id);
    const nested = new Y.XmlElement('mention');
    nested.setAttribute('entityId', mara.id);
    p.insert(0, [new Y.XmlText('Born in '), m]);
    const quote = new Y.XmlElement('blockquote');
    quote.insert(0, [nested]);
    entityBody(doc).insert(0, [p, quote]);
    expect(extractLinks(index, doc).sort()).toEqual([corin.id, mara.id, portSel.id].sort());
  });
});
