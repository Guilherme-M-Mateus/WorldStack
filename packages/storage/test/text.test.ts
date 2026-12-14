import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { addType, createEntity, entityBody, setField } from '@worldstack/core';
import { ftsQuery, plainText, searchableText } from '../src/index.js';

describe('plainText', () => {
  it('joins text from nested blocks and ignores formatting', () => {
    const frag = new Y.Doc().getXmlFragment('body');
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    p.insert(0, [t]);
    const quote = new Y.XmlElement('blockquote');
    const inner = new Y.XmlElement('paragraph');
    inner.insert(0, [new Y.XmlText('Deep')]);
    quote.insert(0, [inner]);
    frag.insert(0, [p, quote]);
    t.insert(0, 'Heir of ');
    t.insert(8, 'Port Sel', { bold: true });
    expect(plainText(frag)).toBe('Heir of Port Sel\nDeep');
  });
});

describe('searchableText', () => {
  it('includes text-like fields and the body, not link ids or image hashes', () => {
    const index = new Y.Doc();
    const place = addType(index, { name: 'Place', icon: '', color: '', fields: [] });
    const t = addType(index, {
      name: 'Character', icon: '', color: '',
      fields: [
        { label: 'Title', kind: 'text' },
        { label: 'Aliases', kind: 'list' },
        { label: 'Home', kind: 'link' },
        { label: 'Portrait', kind: 'image' },
      ],
    });
    const home = createEntity(index, place.id, 'Port Sel').entry;
    const { doc } = createEntity(index, t.id, 'Aria');
    const [title, aliases, link, image] = t.fields.map((f) => f.id) as [string, string, string, string];
    setField(index, doc, title, 'Tide-Reader');
    setField(index, doc, aliases, ['The Drowned Heir', 'Ari']);
    setField(index, doc, link, [home.id]);
    setField(index, doc, image, 'b'.repeat(64));
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Keeper of secrets')]);
    entityBody(doc).insert(0, [p]);
    const text = searchableText(index, doc);
    expect(text).toContain('Tide-Reader');
    expect(text).toContain('The Drowned Heir, Ari');
    expect(text).toContain('Keeper of secrets');
    expect(text).not.toContain(home.id);
    expect(text).not.toContain('b'.repeat(64));
  });
});

describe('ftsQuery', () => {
  it('makes every word a quoted prefix term', () => {
    expect(ftsQuery('  port  se ')).toBe('"port"* "se"*');
  });
  it('strips quotes so input cannot break the query', () => {
    expect(ftsQuery('a"b OR "')).toBe('"ab"* "OR"*');
  });
  it('strips control characters', () => {
    expect(ftsQuery('a\u0000b \u0007 c\u007f')).toBe('"ab"* "c"*');
  });
  it('returns null for blank input', () => {
    expect(ftsQuery('   ')).toBeNull();
  });
});
