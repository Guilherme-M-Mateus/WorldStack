// packages/ai/test/markdown.test.ts
import { expect, it } from 'vitest';
import { linkEntities } from '../src/markdown.js';

it('links entity names outside code', () => {
  expect(linkEntities('Ask [[Aria]] about [[Old Tom (smith)]].')).toBe(
    'Ask [Aria](entity:Aria) about [Old Tom (smith)](entity:Old%20Tom%20%28smith%29).',
  );
  expect(linkEntities('[[A [b]]]')).toBe('[[A [b]]]');
  expect(linkEntities('[[Back\\slash]]')).toBe('[Back\\\\slash](entity:Back%5Cslash)');
});

it('leaves code spans and fenced blocks alone', () => {
  expect(linkEntities('`[[x]]` and ``a ` [[y]]`` then [[z]]')).toBe('`[[x]]` and ``a ` [[y]]`` then [z](entity:z)');
  expect(linkEntities('```\n[[x]]\n```\n[[z]]')).toBe('```\n[[x]]\n```\n[z](entity:z)');
  expect(linkEntities('~~~~md\n[[x]]\n~~~\n[[y]]\n~~~~\n[[z]]')).toBe('~~~~md\n[[x]]\n~~~\n[[y]]\n~~~~\n[z](entity:z)');
  // An unclosed fence (still streaming) keeps the rest as code.
  expect(linkEntities('```\n[[x]]')).toBe('```\n[[x]]');
});
