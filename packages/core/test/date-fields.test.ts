import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, addCalendar, addType, attentionFields, changeFieldKind, convertValue, createEntity, formatDate,
  getFieldValues, parseDate,
} from '../src/index.js';
import type { DateText, FieldDef, FieldKind, WorldDate } from '../src/index.js';

const cal = { ...CALENDAR_TEMPLATES[2]!, id: 'simple' }; // 12 × 30 days, epoch 0
const dates: DateText = { parse: (t) => parseDate(cal, t), format: (d) => formatDate(cal, d) };
const f = (kind: FieldKind): FieldDef => ({ id: 'f', label: 'F', kind, options: {}, gmOnly: false });
const year5: WorldDate = { day: 4 * 360, precision: 'year', circa: false };

describe('date conversions', () => {
  it('parses text into dates and formats dates as text with a calendar', () => {
    expect(convertValue('5', 'text', f('date'), dates)).toEqual({ ok: true, value: year5 });
    expect(convertValue(year5, 'date', f('text'), dates)).toEqual({ ok: true, value: '5' });
    expect(convertValue(year5, 'date', f('date'), dates)).toEqual({ ok: true, value: year5 });
  });

  it('refuses without a calendar, or when the text is not a date', () => {
    expect(convertValue('5', 'text', f('date'))).toEqual({ ok: false });
    expect(convertValue(year5, 'date', f('text'))).toEqual({ ok: false });
    expect(convertValue('the long ago', 'text', f('date'), dates)).toEqual({ ok: false });
    expect(convertValue(year5, 'date', f('number'), dates)).toEqual({ ok: false });
  });

  it('turns dates into a list only through the calendar, never into an empty list', () => {
    expect(convertValue(year5, 'date', f('list'), dates)).toEqual({ ok: true, value: ['5'] });
    expect(convertValue(year5, 'date', f('list'))).toEqual({ ok: false });
  });

  it('only parses text into dates: numbers and lists are refused, not guessed', () => {
    expect(convertValue(5, 'number', f('date'), dates)).toEqual({ ok: false });
    expect(convertValue(['5'], 'list', f('date'), dates)).toEqual({ ok: false });
    expect(convertValue(true, 'boolean', f('date'), dates)).toEqual({ ok: false });
  });
});

describe('date fields in a world', () => {
  it('re-parses text dates from older versions through the default calendar, flagging the rest', () => {
    const index = new Y.Doc();
    addCalendar(index, CALENDAR_TEMPLATES[2]!);
    const t = addType(index, { name: 'Event', icon: '', color: '', fields: [{ label: 'When', kind: 'date' }] });
    const when = t.fields[0]!.id;
    const a = createEntity(index, t.id, 'Flood').doc;
    const b = createEntity(index, t.id, 'Myth').doc;
    a.getMap('fields').set(when, '3 Month 2 340'); // written by an older version as text
    b.getMap('fields').set(when, 'before time');
    expect(attentionFields(index, a)[when]).toMatch(/does not match/);

    expect(changeFieldKind(index, t.id, when, 'date', {}, [a, b])).toEqual({ converted: 1, flagged: 1 });
    expect(getFieldValues(a)[when]).toEqual({ day: 339 * 360 + 30 + 2, precision: 'day', circa: false });
    expect(attentionFields(index, a)).toEqual({});
    expect(getFieldValues(b)[when]).toBe('before time');
    expect(attentionFields(index, b)[when]).toMatch(/Could not convert/);
  });
});
