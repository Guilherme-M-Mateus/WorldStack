import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, addCalendar, checkEntityDoc, checkIndexDoc, createEntity, entityBody, entityMeta,
  installDefaultTemplates, initWorld, recordChange, setCampaignDate, setExistence, setField,
} from '../src/index.js';

/** What the server sees: a fresh doc rebuilt from the bytes a client sent. */
const received = (doc: Y.Doc): Y.Doc => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};
/** Applies to `doc` what a hand-made client wrote with its own getters (e.g. list content where the app keeps a map). */
const foreign = (doc: Y.Doc, write: (raw: Y.Doc) => void) => {
  const raw = new Y.Doc();
  write(raw);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(raw));
};
const nested = (depth: number): Y.XmlElement => {
  const el = new Y.XmlElement('blockquote');
  if (depth > 1) el.insert(0, [nested(depth - 1)]);
  return el;
};
/** The first paragraph's text of an entity body (realWorld writes one). */
const firstText = (doc: Y.Doc) => (entityBody(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText;
const d = (day: number) => ({ day, precision: 'day' as const, circa: false });

function realWorld() {
  const index = new Y.Doc();
  initWorld(index, { name: 'Ashfall' });
  const [character] = installDefaultTemplates(index);
  addCalendar(index, CALENDAR_TEMPLATES[0]!);
  setCampaignDate(index, d(400));
  const { doc } = createEntity(index, character!.id, 'Aria');
  setField(index, doc, character!.fields.find((f) => f.label === 'Title')!.id, 'Tide-Reader');
  recordChange(index, doc, character!.fields.find((f) => f.label === 'Title')!.id, 'Queen', d(410));
  setExistence(index, doc, { from: d(312) });
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText('Heir of the drowned estates')]);
  entityBody(doc).insert(0, [p]);
  return { index, doc, id: entityMeta(doc).id };
}

describe('checkIndexDoc', () => {
  it('accepts everything the app writes, and an empty doc', () => {
    expect(checkIndexDoc(received(realWorld().index))).toEqual([]);
    expect(checkIndexDoc(new Y.Doc())).toEqual([]);
  });

  it.each([
    ['an unknown root', (i: Y.Doc) => i.getMap('junk').set('x', 1)],
    ['a bad field kind', (i: Y.Doc) => {
      const t = [...i.getMap<Y.Map<unknown>>('types').values()][0]!;
      (t.get('fields') as Y.Array<Y.Map<unknown>>).get(0).set('kind', 'script');
    }],
    ['an option on the wrong kind', (i: Y.Doc) => {
      const t = [...i.getMap<Y.Map<unknown>>('types').values()][0]!;
      (t.get('fields') as Y.Array<Y.Map<unknown>>).get(0).set('options', { choices: ['x'] });
    }],
    ['a plain-value type', (i: Y.Doc) => i.getMap('types').set('t1', { name: 'x' })],
    ['a numeric entity name', (i: Y.Doc) => [...i.getMap<Y.Map<unknown>>('entities').values()][0]!.set('name', 5)],
    ['malformed owners', (i: Y.Doc) => [...i.getMap<Y.Map<unknown>>('entities').values()][0]!.set('owners', [1, 2])],
    ['a garbage existence range', (i: Y.Doc) => [...i.getMap<Y.Map<unknown>>('entities').values()][0]!.set('exists', { from: 'soon' })],
    ['an invalid calendar', (i: Y.Doc) => {
      const [id] = [...i.getMap('calendars').keys()];
      i.getMap('calendars').set(id!, { id, name: 'Broken', segments: [{ name: 'A', days: 0 }], weekdays: [], eras: [], moons: [], epoch: 0 });
    }],
    ['a calendar stored under another id', (i: Y.Doc) => i.getMap('calendars').set('other', { ...CALENDAR_TEMPLATES[2]!, id: 'x' })],
    ['a garbage campaign date', (i: Y.Doc) => i.getMap('meta').set('campaignDate', '412')],
    ['list content in a map root', (i: Y.Doc) => foreign(i, (raw) => raw.getArray('entities').push([1]))],
    ['a value over 1 MB', (i: Y.Doc) => [...i.getMap<Y.Map<unknown>>('entities').values()][0]!.set('notes', 'x'.repeat(1_000_000))],
  ])('rejects %s', (_, corrupt) => {
    const { index } = realWorld();
    corrupt(index);
    expect(checkIndexDoc(received(index)).length).toBeGreaterThan(0);
  });

  it('tolerates allowedTypes naming a type that no longer exists (a concurrent removal)', () => {
    const { index } = realWorld();
    const t = [...index.getMap<Y.Map<unknown>>('types').values()].find((x) => x.get('name') === 'Character')!;
    const faction = (t.get('fields') as Y.Array<Y.Map<unknown>>).toArray().find((f) => f.get('label') === 'Faction')!;
    faction.set('options', { many: true, allowedTypes: ['gone'] });
    expect(checkIndexDoc(received(index))).toEqual([]);
  });
});

describe('checkEntityDoc', () => {
  it('accepts everything the app writes, an empty doc, and values that only conflict with their field', () => {
    const { doc, id } = realWorld();
    doc.getMap('fields').set('some-field', 'text where a number belongs'); // flagged by attentionFields, not rejected
    expect(checkEntityDoc(received(doc), id)).toEqual([]);
    expect(checkEntityDoc(new Y.Doc(), id)).toEqual([]);
  });

  it('accepts rich text 32 deep, and list content that was deleted again', () => {
    const { doc, id } = realWorld();
    firstText(doc).format(0, 4, { bold: true, link: { href: 'https://example.com/heir' } });
    entityBody(doc).insert(0, [nested(32)]);
    foreign(doc, (raw) => {
      raw.getArray('meta').push(['x']);
      raw.getArray('meta').delete(0, 1);
    });
    expect(checkEntityDoc(received(doc), id)).toEqual([]);
  });

  it.each([
    ['another entity\'s meta', (doc: Y.Doc) => doc.getMap('meta').set('id', 'someone-else')],
    ['an unknown root', (doc: Y.Doc) => doc.getArray('junk').push([1])],
    ['a numeric name', (doc: Y.Doc) => doc.getMap('meta').set('name', 7)],
    ['a garbage existence range', (doc: Y.Doc) => doc.getMap('meta').set('exists', { from: 1 })],
    ['a nested Yjs type as a value', (doc: Y.Doc) => doc.getMap('fields').set('f', new Y.Map())],
    ['a malformed timeline', (doc: Y.Doc) => doc.getMap('fields').set('f', { timeline: [{ from: 'x', value: 1 }] })],
    ['an oversized timeline', (doc: Y.Doc) => doc.getMap('fields').set('f', { timeline: Array.from({ length: 1001 }, () => ({ value: 1 })) })],
    ['a non-text attention note', (doc: Y.Doc) => doc.getMap('attention').set('f', { x: 1 })],
    ['list content in a map root', (doc: Y.Doc) => foreign(doc, (raw) => raw.getArray('meta').push(['x', 1]))],
    ['plain values in the body', (doc: Y.Doc) => foreign(doc, (raw) => raw.getArray('body').push(['not xml', 42, { evil: true }]))],
    ['map content on the body', (doc: Y.Doc) => foreign(doc, (raw) => raw.getMap('body').set('a', 1))],
    ['a map type inside the body', (doc: Y.Doc) => entityBody(doc).insert(0, [new Y.XmlHook('widget') as never])],
    ['rich text nested over 32 deep', (doc: Y.Doc) => entityBody(doc).insert(0, [nested(33)])],
    ['over 100 000 rich text nodes', (doc: Y.Doc) => entityBody(doc).insert(0, Array.from({ length: 100_001 }, () => new Y.XmlText('')))],
    ['a 500 KB embed in rich text', (doc: Y.Doc) => firstText(doc).insertEmbed(0, { evil: 'x'.repeat(500_000) })],
    ['text nested 200 deep through embeds', (doc: Y.Doc) => {
      let inner = new Y.XmlText();
      firstText(doc).insertEmbed(0, inner);
      for (let i = 0; i < 200; i++) {
        const next = new Y.XmlText();
        inner.insertEmbed(0, next);
        inner = next;
      }
    }],
    ['a 500 KB element attribute', (doc: Y.Doc) => (entityBody(doc).get(0) as Y.XmlElement).setAttribute('onclick', 'y'.repeat(500_000))],
    ['a 500 KB text format', (doc: Y.Doc) => firstText(doc).format(0, 1, { note: 'y'.repeat(500_000) })],
    ['a javascript: link', (doc: Y.Doc) => firstText(doc).format(0, 4, { link: { href: '  JavaScript:alert(1)' } })],
    ['a data: link attribute', (doc: Y.Doc) => (entityBody(doc).get(0) as Y.XmlElement).setAttribute('href', 'data:text/html,<script>')],
    ['a tab-split java\\tscript: link', (doc: Y.Doc) => firstText(doc).format(0, 4, { link: { href: 'java\tscript:alert(1)' } })],
    ['a javascript\\n: link', (doc: Y.Doc) => firstText(doc).format(0, 4, { link: { href: 'javascript\n:alert(1)' } })],
    ['a control-prefixed link', (doc: Y.Doc) => (entityBody(doc).get(0) as Y.XmlElement).setAttribute('href', '\u0001javascript:alert(1)')],
    ['a vbscript: link', (doc: Y.Doc) => firstText(doc).format(0, 4, { link: { href: 'vbscript:x' } })],
    ['a field value over 1 MB', (doc: Y.Doc) => doc.getMap('fields').set('f', { nested: 'x'.repeat(1_000_000) })],
  ])('rejects %s', (_, corrupt) => {
    const { doc, id } = realWorld();
    corrupt(doc);
    expect(checkEntityDoc(received(doc), id).length).toBeGreaterThan(0);
  });

  it('accepts non-URL text that merely looks like a scheme', () => {
    const { doc, id } = realWorld();
    firstText(doc).format(0, 4, { mention: { label: 'Data: the Archive' }, code: { language: 'data: yaml' } });
    expect(checkEntityDoc(received(doc), id)).toEqual([]);
  });
});

it('accepts GM scratch and records only on the GM doc',async()=>{
  const C = await import('../src/index.js');
  const Y = await import('yjs');
  const g = new Y.Doc();
  g.getXmlFragment('scratch').insert(0,[new Y.XmlElement('paragraph')]);
  g.getMap('reveals').set('s',{snippetId:'s',kind:'text',userId:'p',sourceHash:'abc',at:1});
  expect(C.checkGmDoc(g)).toEqual([]);
  expect(C.checkEntityDoc(g,'x')).not.toEqual([]);
  g.getMap('fields').set('bad',new Y.Map());
  expect(C.checkGmDoc(g)).not.toEqual([]);
});

it('rejects invalid reveal records even with valid GM field values', async () => {
  const {checkGmDoc} = await import('../src/index.js');
  const g = new Y.Doc();
  g.getMap('reveals').set('a',{snippetId:'b'});
  expect(checkGmDoc(g)).toContain('Invalid reveal a');
});
