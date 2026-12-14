import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, ValidationError, addCalendar, campaignDate, defaultCalendar, getCalendar, listCalendars,
  removeCalendar, setCampaignDate, setDefaultCalendar, updateCalendar,
} from '../src/index.js';

describe('calendars in the world index', () => {
  it('adds calendars, making the first one the default', () => {
    const index = new Y.Doc();
    const a = addCalendar(index, CALENDAR_TEMPLATES[0]!);
    const b = addCalendar(index, CALENDAR_TEMPLATES[2]!);
    expect(listCalendars(index).map((c) => c.name)).toEqual(['Earth-like', 'Simple 360-day']);
    expect(defaultCalendar(index)?.id).toBe(a.id);
    setDefaultCalendar(index, b.id);
    expect(defaultCalendar(index)?.id).toBe(b.id);
    expect(() => setDefaultCalendar(index, 'nope')).toThrow(ValidationError);
  });

  it('validates on add and update, and leaves the stored calendar untouched when invalid', () => {
    const index = new Y.Doc();
    expect(() => addCalendar(index, { ...CALENDAR_TEMPLATES[2]!, segments: [] , weekdays: ['A', 'a'] })).toThrow(ValidationError);
    expect(listCalendars(index)).toEqual([]);
    const cal = addCalendar(index, CALENDAR_TEMPLATES[2]!);
    expect(() => updateCalendar(index, { ...cal, segments: [{ name: 'X', days: 0 }] })).toThrow(ValidationError);
    expect(getCalendar(index, cal.id)).toEqual(cal);
    updateCalendar(index, { ...cal, name: 'Reckoning' });
    expect(getCalendar(index, cal.id)?.name).toBe('Reckoning');
  });

  it('hands out copies, so callers cannot change stored calendars or the templates', () => {
    const index = new Y.Doc();
    const cal = addCalendar(index, CALENDAR_TEMPLATES[0]!);
    getCalendar(index, cal.id)!.segments[0]!.name = 'Changed';
    cal.segments[1]!.days = 99;
    expect(getCalendar(index, cal.id)?.segments[0]?.name).toBe('January');
    expect(getCalendar(index, cal.id)?.segments[1]?.days).toBe(28);
    expect(CALENDAR_TEMPLATES[0]!.segments[1]!.days).toBe(28);
  });

  it('refuses to remove the default calendar', () => {
    const index = new Y.Doc();
    const a = addCalendar(index, CALENDAR_TEMPLATES[0]!);
    const b = addCalendar(index, CALENDAR_TEMPLATES[1]!);
    expect(() => removeCalendar(index, a.id)).toThrow('another default');
    removeCalendar(index, b.id);
    expect(listCalendars(index).map((c) => c.id)).toEqual([a.id]);
    expect(() => removeCalendar(index, b.id)).toThrow(ValidationError);
  });
});

describe('campaign date', () => {
  it('is unset until the GM sets it, and rejects invalid dates', () => {
    const index = new Y.Doc();
    expect(campaignDate(index)).toBeUndefined();
    setCampaignDate(index, { day: 150_000, precision: 'day', circa: false });
    expect(campaignDate(index)).toEqual({ day: 150_000, precision: 'day', circa: false });
    expect(() => setCampaignDate(index, { day: 1.5, precision: 'day', circa: false })).toThrow(ValidationError);
    expect(() => setCampaignDate(index, { day: 1, precision: 'week', circa: false } as never)).toThrow(ValidationError);
  });
});
