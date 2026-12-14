import { describe, expect, it } from 'vitest';
import { convertValue, validateFieldValue } from '../src/index.js';
import type { FieldDef, FieldKind, FieldOptions } from '../src/index.js';

const f = (kind: FieldKind, options: FieldOptions = {}): FieldDef => ({ id: 'f', label: 'F', kind, options, gmOnly: false });
const HASH = 'a'.repeat(64);

describe('validateFieldValue', () => {
  it.each([
    [f('text'), 'hi'],
    [f('date'), { day: 312, precision: 'year', circa: false }],
    [f('number'), 3.5],
    [f('boolean'), false],
    [f('select', { choices: ['A', 'B'] }), 'B'],
    [f('link'), ['e1']],
    [f('link', { many: true }), ['e1', 'e2']],
    [f('image'), HASH],
    [f('list'), ['x', 'y']],
    [f('number'), null],
  ])('accepts %j = %j', (field, value) => {
    expect(validateFieldValue(field, value)).toBeNull();
  });

  it.each([
    [f('text'), 3],
    [f('date'), 'Year 312'],
    [f('date'), { day: 1.5, precision: 'day', circa: false }],
    [f('number'), Number.NaN],
    [f('number'), '3'],
    [f('boolean'), 'true'],
    [f('select', { choices: ['A'] }), 'C'],
    [f('link'), ['e1', 'e2']],
    [f('link'), 'e1'],
    [f('image'), 'not-a-hash'],
    [f('list'), [1]],
  ])('rejects %j = %j', (field, value) => {
    expect(validateFieldValue(field, value)).not.toBeNull();
  });
});

describe('convertValue', () => {
  it.each([
    ['number', 42, f('text'), '42'],
    ['text', ' 7 ', f('number'), 7],
    ['text', '-2.5', f('number'), -2.5],
    ['text', 'yes', f('boolean'), true],
    ['text', 'B', f('select', { choices: ['A', 'B'] }), 'B'],
    ['text', 'a, b, ,c', f('list'), ['a', 'b', 'c']],
    ['list', ['a', 'b'], f('text'), 'a, b'],
    ['link', ['e1'], f('link', { many: true }), ['e1']],
  ] as const)('converts %s %j', (from, value, to, expected) => {
    expect(convertValue(value, from, to)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ['text', 'seven', f('number')],
    ['text', 'maybe', f('boolean')],
    ['text', 'C', f('select', { choices: ['A'] })],
    ['link', ['e1'], f('text')],
    ['text', 'e1', f('link')],
    ['image', HASH, f('text')],
    ['link', ['e1', 'e2'], f('link')],
    ['text', '0x10', f('number')],
    ['text', '1e3', f('number')],
    ['text', 'Infinity', f('number')],
    ['text', '3.', f('number')],
  ] as const)('refuses %s %j', (from, value, to) => {
    expect(convertValue(value, from, to)).toEqual({ ok: false });
  });
});
