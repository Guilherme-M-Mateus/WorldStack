import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { bodyToMarkdown, markdownToBody } from '../src/index.js';
import type { MarkdownContext, Range } from '../src/index.js';

const names: Record<string, string> = { a1: 'Port Sel', b2: 'Aria Varn' };
const ctx: MarkdownContext = {
  ref: (id) => names[id] ?? id,
  lookup: (ref) => Object.keys(names).find((id) => names[id] === ref || `${names[id]}|${id}` === ref),
  bound: (r) => ({ ...(r.from ? { from: `y${(r.from as { day: number }).day}` } : {}), ...(r.to ? { to: `y${(r.to as { day: number }).day}` } : {}) }),
  parseBound: (b) => {
    const read = (s?: string) => (s && /^y-?\d+$/.test(s) ? { day: Number(s.slice(1)), precision: 'year' as const, circa: false } : undefined);
    if ((b.from && !read(b.from)) || (b.to && !read(b.to))) return undefined;
    const r: Range = {};
    if (b.from) r.from = read(b.from)!;
    if (b.to) r.to = read(b.to)!;
    return r;
  },
};

/** Reads Markdown into a fresh doc's body and writes it back. */
function roundTrip(md: string): { doc: Y.Doc; out: string } {
  const doc = new Y.Doc();
  const body = doc.getXmlFragment('body');
  body.insert(0, markdownToBody(md, ctx));
  return { doc, out: bodyToMarkdown(body, ctx) };
}

describe('body Markdown', () => {
  it.each([
    ['paragraphs', 'One line.\n\nAnother paragraph.'],
    ['headings', '# Title\n\n### Small'],
    ['marks', 'Plain **bold** *italic* ~~gone~~ `x = 1` and ***both***.'],
    ['code with backticks', 'Use ``a`b`` here.'],
    ['escapes', 'Stars \\* and \\_under\\_ and \\[\\[not a link\\]\\] stay text.'],
    ['line-start lookalikes', '\\# not a heading\n\n\\- not a list\n\n1\\. not ordered'],
    ['hard break', 'first\\\nsecond'],
    ['mentions', 'Aria lives in [[Port Sel]], says [[Aria Varn]].'],
    ['bullet list', '- one\n- two\n  - nested\n- three'],
    ['ordered list', '3. three\n4. four'],
    ['list item with two paragraphs', '- first\n\n  second\n- next'],
    ['quote', '> quoted\n>\n> - with a list'],
    ['code block', '```ts\nconst a = 1;\n\nconst b = 2;\n```'],
    ['code block containing fences', '````\n```\ninner\n```\n````'],
    ['rule', 'above\n\n---\n\nbelow'],
    ['dated block', ':::when from="y300" to="y340"\nShe ruled the coast.\n:::\n\nTimeless.'],
  ])('round-trips %s', (_, md) => {
    expect(roundTrip(md).out).toBe(md);
  });

  it('stores what the editor stores', () => {
    const { doc } = roundTrip('## Hi **there** [[Port Sel]]\n\n:::when from="y5"\n- item\n:::');
    const [h, list] = doc.getXmlFragment('body').toArray() as Y.XmlElement[];
    expect(h!.nodeName).toBe('heading');
    expect(h!.getAttribute('level')).toBe(2);
    const [text, mention] = h!.toArray();
    expect((text as Y.XmlText).toDelta()).toEqual([{ insert: 'Hi ' }, { insert: 'there', attributes: { bold: {} } }, { insert: ' ' }]);
    expect((mention as Y.XmlElement).getAttribute('entityId')).toBe('a1');
    expect(list!.nodeName).toBe('bulletList');
    expect(list!.getAttribute('when')).toEqual({ from: { day: 5, precision: 'year', circa: false } });
  });

  it('keeps unknown names and unknown Markdown as text', () => {
    expect(roundTrip('Meet [[Nobody]].').out).toBe('Meet \\[\\[Nobody\\]\\].');
    expect(roundTrip('| a | b |\n|---|---|').out).toBe('| a | b | |---|---|');
    expect(roundTrip('snake_case_name stays').out).toBe('snake\\_case\\_name stays');
  });

  it('keeps the text of a block whose date it cannot read', () => {
    expect(roundTrip(':::when from="someday"\nStill here.\n:::').out).toBe('Still here.');
  });

  it('accepts other common spellings', () => {
    expect(roundTrip('* a\n* b').out).toBe('- a\n- b');
    expect(roundTrip('__bold__ _it_').out).toBe('**bold** *it*');
    expect(roundTrip('a\nsoft break').out).toBe('a soft break');
    expect(roundTrip('# Title #').out).toBe('# Title');
  });
});
