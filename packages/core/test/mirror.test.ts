import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, MAP_TYPE, MirrorParseError, addCalendar, addType, applyEntityFile, applyMapSidecar, createEntity,
  ensureMapType, entityBody, entityMeta, entityToMarkdown, fieldKeys, fileName, getFieldValues, getType, initWorld,
  mapSidecar, markdownToBody, mirrorContext, parseDate, parseEntityFile, parseMapSidecar, setExistence, setField,
} from '../src/index.js';

function world() {
  const index = new Y.Doc();
  initWorld(index, { name: 'Ashfall' });
  const cal = addCalendar(index, CALENDAR_TEMPLATES[0]!);
  const date = (s: string) => parseDate(cal, s)!;
  const place = addType(index, { name: 'Location', icon: '', color: '', fields: [] });
  const event = addType(index, { name: 'Event', icon: '', color: '', fields: [] });
  const person = addType(index, {
    name: 'Character', icon: '', color: '',
    fields: [
      { label: 'Title', kind: 'text' },
      { label: 'Age', kind: 'number' },
      { label: 'Alive', kind: 'boolean' },
      { label: 'Born', kind: 'date' },
      { label: 'Mood', kind: 'select', options: { choices: ['calm', 'angry'] } },
      { label: 'Home', kind: 'link' },
      { label: 'Allies', kind: 'link', options: { many: true } },
      { label: 'Tags', kind: 'list' },
      { label: 'Portrait', kind: 'image' },
      { label: 'Ruler', kind: 'text' },
      { label: 'id', kind: 'text' },
      { label: 'Title', kind: 'text' },
      { label: 'Motive', kind: 'text', gmOnly: true },
    ],
  });
  const port = createEntity(index, place.id, 'Port Sel');
  const flood = createEntity(index, event.id, 'The Flood');
  setExistence(index, flood.doc, { from: date('340'), to: date('341') });
  const aria = createEntity(index, person.id, 'Aria Varn');
  const field = (label: string, n = 0) => getType(index, person.id)!.fields.filter((f) => f.label === label)[n]!.id;
  return { gm:new Y.Doc(), index, cal, date, place, person, port, flood, aria, field };
}

const fill = (w: ReturnType<typeof world>) => {
  const { index, aria, field, port, flood, date } = w;
  const d = aria.doc;
  setField(index, d, field('Title'), 'Warden');
  setField(index, d, field('Age'), 41);
  setField(index, d, field('Alive'), true);
  setField(index, d, field('Born'), date('12 March 300'));
  setField(index, d, field('Mood'), 'calm');
  setField(index, d, field('Home'), [port.entry.id]);
  setField(index, d, field('Allies'), [port.entry.id]);
  setField(index, d, field('Tags'), ['brave', 'tired']);
  setField(index, d, field('Portrait'), 'a'.repeat(64));
  setField(index, d, field('Ruler'), {
    timeline: [{ value: 'Varn', to: { event: flood.entry.id, edge: 'start' } }, { value: 'Hale', from: { event: flood.entry.id, edge: 'end' } }],
  });
  setField(index, d, field('id'), 'reserved label');
  setField(index, d, field('Title', 1), 'second title');
  setField(index, d, field('Motive'), 'Revenge',w.gm);
  setExistence(index, d, { from: date('300'), to: { event: flood.entry.id, edge: 'start' } });
  const ctx = mirrorContext(index);
  entityBody(d).insert(0, markdownToBody('Keeps the [[Port Sel]] light.\n\n:::when from="@The Flood"\nShe drowned.\n:::', ctx));
};

describe('entity files', () => {
  it('writes every field kind, anchors and GM-only fields', () => {
    const w = world();
    fill(w);
    const text = entityToMarkdown(mirrorContext(w.index), w.aria.doc, false,{gm:w.gm});
    expect(text).toBe(`---
id: ${w.aria.entry.id}
type: Character
exists:
  from: "300"
  to: "@The Flood"
Title: Warden
Age: 41
Alive: true
Born: 12th of March 300
Mood: calm
Home: "[[Port Sel]]"
Allies:
  - "[[Port Sel]]"
Tags:
  - brave
  - tired
Portrait: ${'a'.repeat(64)}
Ruler:
  - value: Varn
    to: "@The Flood"
  - value: Hale
    from: "@The Flood#end"
id (2): reserved label
Title (2): second title
gm:
  Motive: Revenge
---

Keeps the [[Port Sel]] light.

:::when from="@The Flood"
She drowned.
:::
`);
  });

  it('reads back into the same values', () => {
    const w = world();
    fill(w);
    const ctx = mirrorContext(w.index);
    const text = entityToMarkdown(ctx, w.aria.doc, false,{gm:w.gm});
    const fresh = createEntity(w.index, w.person.id, 'Copy');
    const gm = new Y.Doc();
    expect(applyEntityFile(ctx, fresh.doc, undefined, parseEntityFile(text),{gm})).toEqual([]);
    expect(getFieldValues(gm)[w.field('Motive')]).toBe('Revenge');
    expect(getFieldValues(fresh.doc)).toEqual(getFieldValues(w.aria.doc));
    expect(entityMeta(fresh.doc).exists).toEqual(entityMeta(w.aria.doc).exists);
    expect(entityToMarkdown(ctx, fresh.doc, false,{gm}).replace(fresh.entry.id, w.aria.entry.id)).toBe(text);
  });

  it('names duplicates and odd names by id, and falls back to raw dates without a calendar', () => {
    const index = new Y.Doc();
    initWorld(index, { name: 'w' });
    const t = addType(index, { name: 'T', icon: '', color: '', fields: [{ label: 'When', kind: 'date' }, { label: 'L', kind: 'link', options: { many: true } }] });
    const a = createEntity(index, t.id, 'Twin');
    const b = createEntity(index, t.id, 'Twin');
    const c = createEntity(index, t.id, 'A|B');
    setField(index, c.doc, getType(index, t.id)!.fields[0]!.id, { day: 5, precision: 'day', circa: true });
    setField(index, c.doc, getType(index, t.id)!.fields[1]!.id, [a.entry.id, b.entry.id]);
    const text = entityToMarkdown(mirrorContext(index), c.doc, true);
    expect(text).toContain('name: A|B\n');
    expect(text).toContain('When: =5/day/c\n');
    expect(text).toContain(`- "[[Twin|${a.entry.id}]]"\n  - "[[Twin|${b.entry.id}]]"`);
    const copy = createEntity(index, t.id, 'Copy');
    expect(applyEntityFile(mirrorContext(index), copy.doc, undefined, parseEntityFile(text))).toEqual([]);
    expect(getFieldValues(copy.doc)).toEqual(getFieldValues(c.doc));
  });

  it('reports unreadable frontmatter, unknown fields and invalid values without applying them', () => {
    expect(() => parseEntityFile('---\nTitle: [unclosed\n---\nbody')).toThrow(MirrorParseError);
    expect(() => parseEntityFile('---\n- a list\n---\n')).toThrow(MirrorParseError);
    expect(parseEntityFile('Just a note.')).toEqual({ front: {}, body: 'Just a note.' });
    const w = world();
    const ctx = mirrorContext(w.index);
    const problems = applyEntityFile(ctx, w.aria.doc, undefined, parseEntityFile(
      '---\ntype: Location\nNope: 1\nAge: old\nMood: sleepy\nHome: "[[Nowhere]]"\nBorn: someday\nTitle: ok\n---\n',
    ));
    expect(problems).toEqual([
      'type can only be changed in the app',
      'Nope: no such field',
      'Age: Age must be a finite number',
      'Mood: Mood must be one of: calm, angry',
      'Home: no entity named [[Nowhere]]',
      'Born: cannot read the date "someday"',
    ]);
    expect(getFieldValues(w.aria.doc)).toEqual({ [w.field('Title')]: 'ok' });
  });

  it('applies only what the file changed, keeping concurrent edits in the doc', () => {
    const w = world();
    const { index, aria, field } = w;
    setField(index, aria.doc, field('Title'), 'Warden');
    setField(index, aria.doc, field('Age'), 41);
    let ctx = mirrorContext(index);
    entityBody(aria.doc).insert(0, markdownToBody('First.\n\nSecond.\n\nThird.', ctx));
    const base = entityToMarkdown(ctx, aria.doc, false);
    // the app keeps editing: Age and the third paragraph
    setField(index, aria.doc, field('Age'), 42);
    entityBody(aria.doc).delete(2, 1);
    entityBody(aria.doc).insert(2, markdownToBody('Third, edited in the app.', ctx));
    // the user edits the file from the base: Title and the second paragraph, and adds one at the end
    const theirs = base.replace('Title: Warden', 'Title: Captain').replace('Second.', 'Second, edited in the file.').replace('Third.', 'Third.\n\nFourth.');
    ctx = mirrorContext(index);
    expect(applyEntityFile(ctx, aria.doc, parseEntityFile(base), parseEntityFile(theirs))).toEqual([]);
    expect(getFieldValues(aria.doc)).toEqual({ [field('Title')]: 'Captain', [field('Age')]: 42 });
    expect(entityToMarkdown(ctx, aria.doc, false).split('---\n')[2]).toBe(
      '\nFirst.\n\nSecond, edited in the file.\n\nThird, edited in the app.\n\nFourth.\n',
    );
  });

  it('clears a field whose key was removed and dates and undates existence', () => {
    const w = world();
    setField(w.index, w.aria.doc, w.field('Title'), 'Warden');
    const ctx = mirrorContext(w.index);
    const base = parseEntityFile(entityToMarkdown(ctx, w.aria.doc, false));
    const theirs = { ...base, front: { ...base.front, exists: { from: '300' } } as Record<string, unknown> };
    delete theirs.front.Title;
    expect(applyEntityFile(ctx, w.aria.doc, base, theirs)).toEqual([]);
    expect(getFieldValues(w.aria.doc)).toEqual({});
    expect(entityMeta(w.aria.doc).exists).toEqual({ from: w.date('300') });
    expect(applyEntityFile(ctx, w.aria.doc, theirs, base)).toEqual([]);
    expect(entityMeta(w.aria.doc).exists).toBeUndefined();
  });
});

describe('file names and keys', () => {
  it('replaces characters file systems refuse', () => {
    expect(fileName('A/B: "C"?')).toBe('A_B_ _C__');
    expect(fileName('..hidden')).toBe('_hidden');
    expect(fileName('trailing. ')).toBe('trailing');
    expect(fileName('')).toBe('_');
  });

  it('keeps GM-only labels apart from public ones', () => {
    const { pub, gm } = fieldKeys({ id: 't', name: 'T', icon: '', color: '', fields: [
      { id: '1', label: 'Notes', kind: 'text', options: {}, gmOnly: false },
      { id: '2', label: 'Notes', kind: 'text', options: {}, gmOnly: true },
      { id: '3', label: 'gm', kind: 'text', options: {}, gmOnly: false },
    ] });
    expect([...pub.keys()]).toEqual(['Notes', 'gm (2)']);
    expect([...gm.keys()]).toEqual(['Notes']);
  });
});

describe('map sidecars', () => {
  function mapWorld() {
    const w = world();
    ensureMapType(w.index);
    const map = createEntity(w.index, MAP_TYPE, 'Coast');
    const m = map.doc.getMap('map');
    m.set('base', { kind: 'image', hash: 'b'.repeat(64) });
    m.set('pin:019b0000-0000-7000-8000-000000000001', { type: 'Point', coordinates: [0.25, 0.5], entityId: w.port.entry.id });
    return { ...w, map };
  }

  it('writes base and pins and reads them back', () => {
    const { index, map } = mapWorld();
    const text = mapSidecar(mirrorContext(index), map.doc);
    expect(JSON.parse(text)).toEqual({
      base: { kind: 'image', hash: 'b'.repeat(64) },
      pins: [{ id: '019b0000-0000-7000-8000-000000000001', at: [0.25, 0.5], entity: '[[Port Sel]]' }],
    });
    expect(() => parseMapSidecar('{nope')).toThrow(MirrorParseError);
  });

  it('round-trips grid and shape edits without overwriting concurrent additions', () => {
    const { index, map } = mapWorld();
    const ctx = mirrorContext(index);
    const key = 'shape:019b0000-0000-7000-8000-000000000001';
    const settings = { pixels: 25, unit: 'km', grid: 'square', size: 2, x: -3, y: 1 };
    const label = { type: 'Label', text: 'Port', coordinates: [0.2, 0.3], color: '#334455' };
    const original = parseMapSidecar(mapSidecar(ctx, map.doc));
    const file = { ...original, settings, shapes: { [key]: label } };
    expect(applyMapSidecar(ctx, map.doc, original, file)).toEqual([]);
    expect(parseMapSidecar(mapSidecar(ctx, map.doc))).toEqual(file);
    const data = map.doc.getMap('map');
    data.set(key.slice(0, -1) + '2', label);
    expect(applyMapSidecar(ctx, map.doc, file, { ...file, settings: { ...settings, pixels: 0 }, shapes: {} }))
      .toEqual(['Invalid map scale or grid']);
    expect(data.get('settings')).toEqual(settings);
    expect(data.has(key)).toBe(false);
    expect(data.has(key.slice(0, -1) + '2')).toBe(true);
  });

  it('applies moved, added and deleted pins', () => {
    const { index, map, aria } = mapWorld();
    const ctx = mirrorContext(index);
    const base = parseMapSidecar(mapSidecar(ctx, map.doc));
    const theirs = {
      base: null,
      pins: [{ at: [0.1, 0.2], entity: '[[Aria Varn]]' }, { at: [2, 0], entity: '[[Port Sel]]' }, { at: [0, 0], entity: '[[Nobody]]' }],
    };
    expect(applyMapSidecar(ctx, map.doc, base, theirs)).toEqual([
      'pins: [[Port Sel]] needs "at": [x, y] between 0 and 1 and valid "from"/"to" dates',
      'pins: no entity named [[Nobody]]',
    ]);
    const entries = [...map.doc.getMap('map').entries()];
    expect(entries).toHaveLength(1);
    expect(entries[0]![0]).toMatch(/^pin:[a-f0-9-]{36}$/);
    expect(entries[0]![1]).toEqual({ type: 'Point', coordinates: [0.1, 0.2], entityId: aria.entry.id });
  });
});

it('round trips a private body and fields separately and discards known input',()=>{
  const {index,aria,field} = world(), ctx = mirrorContext(index);
  const g = new Y.Doc(), dest = new Y.Doc();
  setField(index,aria.doc,field('Motive'),'Crown',g);
  entityBody(g).insert(0,markdownToBody('**Hidden** [[Port Sel]]',ctx));
  entityBody(aria.doc).insert(0,markdownToBody('Public',ctx));
  const md = entityToMarkdown(ctx,aria.doc,false,{gm:g});
  expect(md).toContain('gm:\n  Motive: Crown');
  expect(md).toContain(':::secret\n');
  const file = parseEntityFile(md);
  expect(file.body).toBe('Public');
  expect(file.secret).toContain('[[Port Sel]]');
  const copy = createEntity(index,aria.entry.typeId,'Copy');
  expect(applyEntityFile(ctx,copy.doc,undefined,file,{gm:dest})).toEqual([]);
  expect(dest.getMap('fields').get(field('Motive'))).toBe('Crown');
  expect(entityBody(dest).toString()).toBe(entityBody(g).toString());
  expect(copy.doc.getMap('fields').has(field('Motive'))).toBe(false);
  const player = entityToMarkdown(ctx,aria.doc,false,{known:'A clue'});
  expect(player).not.toContain('Crown');
  expect(player).toContain(':::known\nA clue\n:::');
  expect(parseEntityFile(player).body).toBe('Public');
  expect(()=>parseEntityFile('Public\n:::secret\nleak')).toThrow(MirrorParseError);
  expect(()=>parseEntityFile('Public\n:::secret extra\nleak\n:::')).toThrow(MirrorParseError);
  expect(parseEntityFile('```\n:::secret\n```').body).toContain(':::secret');
  expect(parseEntityFile('A\n:::secret\n:::when from="300"\nx\n:::\n:::').secret).toContain('x\n:::');
});
