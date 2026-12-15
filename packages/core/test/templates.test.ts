import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { imageHashes, applyDefaultFields, restoreLinkRestrictions, attentionFields, createEntity, ensureMapType, getFieldValues, setField, setFieldOptions } from '../src/index.js';
import { DEFAULT_TEMPLATES, getType, installDefaultTemplates, listTypes } from '../src/index.js';

describe('default templates', () => {
  it('installs every template as a valid type', () => {
    const index = new Y.Doc();
    const types = installDefaultTemplates(index);
    expect(types.map((t) => t.name)).toEqual(DEFAULT_TEMPLATES.map((t) => t.name));
    expect(listTypes(index)).toHaveLength(DEFAULT_TEMPLATES.length);
  });

  it('does nothing when the world already has types', () => {
    const index = new Y.Doc();
    installDefaultTemplates(index);
    expect(installDefaultTemplates(index)).toEqual([]);
    expect(listTypes(index)).toHaveLength(DEFAULT_TEMPLATES.length);
  });

  it('does not share option objects between templates and the doc', () => {
    const index = new Y.Doc();
    const types = installDefaultTemplates(index);
    const i = types[0]!.fields.findIndex((f) => f.kind === 'select');
    const template = DEFAULT_TEMPLATES[0]!.fields[i]!.options!.choices!;
    const before = [...template];
    template.push('Ghost');
    expect(getType(index, types[0]!.id)!.fields[i]!.options.choices).toEqual(before);
    template.pop();
    getType(index, types[0]!.id)!.fields[i]!.options.choices!.push('Ghost');
    expect(getType(index, types[0]!.id)!.fields[i]!.options.choices).toEqual(before);
    expect(template).toEqual(before);
  });
});

it('restricts rulers, maps, inventory and relationships using world-specific IDs', () => {
  const index = new Y.Doc();
  const types = installDefaultTemplates(index);
  const type = (name: string) => types.find(t => t.name === name)!;
  const field = (name: string, label: string) => type(name).fields.find(f => f.label === label)!.id;
  const hero = createEntity(index, type('Character').id, 'Aria');
  const ally = createEntity(index, type('Character').id, 'Ben');
  const place = createEntity(index, type('Location').id, 'Port');
  const guild = createEntity(index, type('Faction').id, 'Guild');
  const item = createEntity(index, type('Item').id, 'Ring');
  const maps = ['Coast', 'City'].map(name => createEntity(index, ensureMapType(index).id, name).entry.id);
  const ruler = field('Location', 'Ruler');
  for (const owner of [hero, guild]) setField(index, place.doc, ruler, [owner.entry.id]);
  expect(() => setField(index, place.doc, ruler, { timeline: [{ value: [item.entry.id] }] })).toThrow('not an allowed type');
  setField(index, place.doc, field('Location', 'Maps'), maps);
  expect(() => setField(index, place.doc, field('Location', 'Maps'), [hero.entry.id])).toThrow();
  setField(index, hero.doc, field('Character', 'Inventory'), [item.entry.id]);
  setField(index, hero.doc, field('Character', 'Relationships'), [ally.entry.id]);
  expect(() => setField(index, hero.doc, field('Character', 'Relationships'), [item.entry.id])).toThrow();
  for (const label of ['Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma', 'Health (HP)', 'Max HP', 'Temporary HP'])
    setField(index, hero.doc, field('Character', label), 10);
  const status = field('Character', 'Status');
  for (const value of ['Injured', 'Dying']) setField(index, hero.doc, status, value);
  setFieldOptions(index, type('Character').id, status, { choices: ['Sleeping'] });
  applyDefaultFields(index, type('Character').id);
  setField(index, hero.doc, status, 'Sleeping');
  setField(index, hero.doc, status, 'Alive');

  setFieldOptions(index, type('Location').id, ruler, {});
  setField(index, place.doc, ruler, [item.entry.id]);
  applyDefaultFields(index, type('Location').id);
  expect(getFieldValues(place.doc)[ruler]).toEqual([item.entry.id]);
  expect(attentionFields(index, place.doc)[ruler]).toContain('not an allowed type');
  expect(getType(index, type('Location').id)).toEqual(type('Location'));
});

it('limits starter links and preserves conflicting links when updating older worlds', () => {
  const index = new Y.Doc();
  const types = installDefaultTemplates(index);
  const type = (name: string) => types.find(t => t.name === name)!;
  const cases: [string, string, string[]][] = [
    ['Character', 'Faction', ['Faction']],
    ['Character', 'Home', ['Location']],
    ['Location', 'Region', ['Location']],
    ['Faction', 'Leader', ['Character']],
    ['Faction', 'Headquarters', ['Location']],
    ['Item', 'Owner', ['Character', 'Faction']],
    ['Item', 'Location', ['Location']],
    ['Event', 'Participants', ['Character', 'Faction']],
    ['Event', 'Location', ['Location']],
  ];
  for (const [source, label, targets] of cases) {
    const field = type(source).fields.find(f => f.label === label)!;
    expect(field.options.allowedTypes).toEqual(targets.map(name => type(name).id));
  }
  const hero = createEntity(index, type('Character').id, 'Aria');
  const ally = createEntity(index, type('Character').id, 'Ben');
  const place = createEntity(index, type('Location').id, 'Port');
  const guild = createEntity(index, type('Faction').id, 'Guild');
  const faction = type('Character').fields.find(f => f.label === 'Faction')!.id;
  setField(index, hero.doc, faction, [guild.entry.id]);
  for (const invalid of [ally, place]) {
    expect(() => setField(index, hero.doc, faction, [guild.entry.id, invalid.entry.id])).toThrow('not an allowed type');
    expect(() => setField(index, hero.doc, faction, {timeline: [{value: [invalid.entry.id]}]})).toThrow('not an allowed type');
  }
  setFieldOptions(index, type('Character').id, faction, {many: true});
  setField(index, hero.doc, faction, [place.entry.id]);
  applyDefaultFields(index, type('Character').id);
  expect(getFieldValues(hero.doc)[faction]).toEqual([place.entry.id]);
  expect(attentionFields(index, hero.doc)[faction]).toContain('not an allowed type');
});

it('accepts multiclass characters and shares only public gallery assets across dates', () => {
  const index = new Y.Doc();
  const character = installDefaultTemplates(index)[0]!;
  const { doc } = createEntity(index, character.id, 'Ben');
  const classes = character.fields.find(f => f.label === 'Class')!;
  const gallery = character.fields.find(f => f.label === 'Gallery')!;
  const portrait = character.fields.find(f => f.label === 'Portrait')!;
  setField(index, doc, classes.id, ['Fighter', 'Wizard']);
  expect(() => setField(index, doc, classes.id, ['Invalid'])).toThrow();
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
  expect(() => setField(index, doc, gallery.id, [a, 'invalid'])).toThrow();
  expect(() => setField(index, doc, portrait.id, [a])).toThrow();
  setField(index, doc, portrait.id, c);
  setField(index, doc, gallery.id, { timeline: [{ value: [a, b] }] });
  expect(imageHashes(doc, character)).toEqual(new Set([a, b, c]));
  gallery.gmOnly = true;
  expect(imageHashes(doc, character)).toEqual(new Set([c]));
});

it('restoreLinkRestrictions restricts legacy unrestricted link fields but keeps custom ones', () => {
  const index = new Y.Doc();
  const types = installDefaultTemplates(index);
  const character = types.find((t) => t.name === 'Character')!;
  const faction = character.fields.find((f) => f.label === 'Faction')!;
  const home = character.fields.find((f) => f.label === 'Home')!;
  setFieldOptions(index, character.id, faction.id, { many: true }); // legacy: any type
  const custom = types.find((t) => t.name === 'Note')!.id;
  setFieldOptions(index, character.id, home.id, { allowedTypes: [custom] });
  restoreLinkRestrictions(index);
  const after = getType(index, character.id)!.fields;
  expect(after.find((f) => f.label === 'Faction')!.options.allowedTypes).toEqual([types.find((t) => t.name === 'Faction')!.id]);
  expect(after.find((f) => f.label === 'Home')!.options.allowedTypes).toEqual([custom]);
});
