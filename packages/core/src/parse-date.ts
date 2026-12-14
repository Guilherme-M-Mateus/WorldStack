import { fromParts, segmentDays, toParts, yearStart } from './calendar.js';
import type { CalendarDef } from './calendar.js';
import { mod } from './dates.js';
import { ValidationError } from './schema.js';
import type { Precision, WorldDate } from './dates.js';

/**
 * Turns a year as written ("412", "412 AS", "12 BS") into the calendar's year number; a bare number is in the
 * last era. Refuses years outside their era, except that the first era also counts back ("0 AS", "-5 AS").
 */
function parseYear(cal: CalendarDef, n: number, abbr: string | undefined): number | undefined {
  if (cal.eras.length === 0) return abbr ? undefined : n;
  const i = abbr ? cal.eras.findIndex((e) => e.abbr.toLowerCase() === abbr.toLowerCase()) : cal.eras.length - 1;
  const era = cal.eras[i];
  if (!era) return undefined;
  if (n < 1) return i === 0 ? era.startYear + n - 1 : undefined;
  const next = cal.eras[i + 1];
  const year = era.countDown ? next!.startYear - n : era.startYear + n - 1;
  return year >= era.startYear && (!next || year < next.startYear) ? year : undefined;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function shift(cal: CalendarDef, from: WorldDate, amount: number, unit: string): WorldDate | undefined {
  const u = unit.replace(/s$/, '');
  if (u === 'day') return { day: from.day + amount, precision: 'day', circa: false };
  if (u === 'week') return { day: from.day + amount * (cal.weekdays.length || 7), precision: 'day', circa: false };
  if (cal.segments.length === 0) return undefined;
  const p = toParts(cal, from.day);
  if (u === 'year') {
    const year = p.year + amount;
    const day = Math.min(p.day, segmentDays(cal.segments[p.segment]!, year));
    return { day: fromParts(cal, { ...p, year, day }), precision: from.precision, circa: false };
  }
  // months: step over months only, skipping intercalary segments
  const months = cal.segments.map((s, i) => ({ s, i })).filter((m) => !m.s.intercalary);
  let idx = months.findIndex((m) => m.i >= p.segment);
  if (idx === -1) idx = months.length; // intercalary days after the last month: the next month is next year's first
  let year = p.year;
  // on intercalary days idx already points at the next month, so "+1 month" is that month
  idx += cal.segments[p.segment]!.intercalary && amount > 0 ? amount - 1 : amount;
  year += Math.floor(idx / months.length);
  idx = mod(idx, months.length);
  const seg = months[idx]!.i;
  const day = Math.min(p.day, segmentDays(cal.segments[seg]!, year));
  return { day: fromParts(cal, { year, segment: seg, day }), precision: from.precision === 'year' ? 'month' : from.precision, circa: false };
}

/**
 * Reads a date as people write it in this calendar: "3 Ashmonth 412", "3rd of Ashmonth 412", "Ashmonth 412",
 * "412", "412 AS", "Year 300, 1st of March", "c. 400", "early 412", and relative to `now`:
 * "+3 days", "-1 week", "+2 months", "today", "yesterday", "tomorrow". Returns undefined if it can't,
 * including when the date would be beyond the safe integer day range.
 */
export function parseDate(cal: CalendarDef, input: string, now?: WorldDate): WorldDate | undefined {
  try {
    const date = read(cal, input, now);
    return date && Number.isSafeInteger(date.day) ? date : undefined;
  } catch (e) {
    if (e instanceof ValidationError) return undefined; // e.g. a year so far away its days aren't safe integers
    throw e;
  }
}

function read(cal: CalendarDef, input: string, now?: WorldDate): WorldDate | undefined {
  let text = input.trim().replace(/\s+/g, ' ');
  if (!text) return undefined;

  const rel = /^([+-]) ?(\d+) ?(days?|weeks?|months?|years?)$/i.exec(text);
  if (rel) return now && shift(cal, now, (rel[1] === '-' ? -1 : 1) * Number(rel[2]), rel[3]!.toLowerCase());
  const word = { today: 0, yesterday: -1, tomorrow: 1 }[text.toLowerCase()];
  if (word !== undefined) return now && { day: now.day + word, precision: 'day', circa: false };

  let circa = false;
  // only "c.", "ca." (dot required) and "circa ", so names like "Cold" or "Cycle" aren't read as circa
  const c = /^(?:c\. ?|ca\. ?|circa )(.+)$/i.exec(text);
  if (c) {
    circa = true;
    text = c[1]!;
  }

  if (cal.segments.length === 0) {
    const m = new RegExp(`^(?:${escape(cal.dayLabel ?? 'Day')} )?(-?\\d+)$`, 'i').exec(text);
    return m ? { day: cal.epoch + Number(m[1]) - 1, precision: 'day', circa } : undefined;
  }

  // "early 412"; anything else starting with early/mid/late may be a month name ("Early Frost 412")
  const part = /^(early|mid|late) (.+)$/i.exec(text);
  const partYear = part && parseDate(cal, part[2]!);
  if (part && partYear?.precision === 'year') {
    const y = toParts(cal, partYear.day).year;
    const months = cal.segments.map((s, i) => ({ s, i })).filter((m) => !m.s.intercalary);
    const pick = { early: 0, mid: Math.floor((months.length - 1) / 2), late: months.length - 1 }[part[1]!.toLowerCase() as 'early'];
    return { day: fromParts(cal, { year: y, segment: months[pick]!.i, day: 1 }), precision: 'month', circa: true };
  }

  const names = [...cal.segments.map((s) => s.name)].sort((a, b) => b.length - a.length).map(escape).join('|');
  const abbrs = cal.eras.map((e) => escape(e.abbr)).join('|');
  const yearRe = `(?:year )?(-?\\d+)${abbrs ? `(?: (${abbrs}))?` : '()'}`;
  const dayRe = `(\\d+)(?:st|nd|rd|th)?(?: of)?`;
  const dayFirst = new RegExp(`^(?:${dayRe} )?(?:(${names}),? )?${yearRe}$`, 'i').exec(text);
  const yearFirst = new RegExp(`^${yearRe},? (?:${dayRe} )?(${names})$`, 'i').exec(text);
  const m = dayFirst ?? yearFirst;
  if (!m) return undefined;
  const [dayNum, segName, yearNum, abbr] = dayFirst ? [m[1], m[2], m[3]!, m[4]] : [m[3], m[4], m[1]!, m[2]];

  const year = parseYear(cal, Number(yearNum), abbr || undefined);
  if (year === undefined) return undefined;
  if (!segName) {
    if (dayNum) return undefined;
    return { day: yearStart(cal, year), precision: 'year', circa };
  }
  const segment = cal.segments.findIndex((s) => s.name.toLowerCase() === segName!.toLowerCase());
  const day = dayNum ? Number(dayNum) : 1;
  const len = segmentDays(cal.segments[segment]!, year);
  if (day < 1 || day > len) return undefined;
  const precision: Precision = dayNum || len === 1 ? 'day' : 'month';
  return { day: fromParts(cal, { year, segment, day }), precision, circa };
}
