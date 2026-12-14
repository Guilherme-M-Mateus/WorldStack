/** How exact a date is. A "year" date is the first day of that year for comparisons. */
export type Precision = 'year' | 'month' | 'day';

/**
 * An in-world date. `day` is an absolute day number shared by every calendar in the world;
 * calendars only turn it into text and back (features spec §T).
 */
export interface WorldDate {
  day: number;
  precision: Precision;
  circa: boolean;
}

const PRECISIONS: readonly Precision[] = ['year', 'month', 'day'];

export function isWorldDate(v: unknown): v is WorldDate {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const d = v as Record<string, unknown>;
  return (
    Object.keys(d).length === 3 &&
    Number.isSafeInteger(d.day) &&
    PRECISIONS.includes(d.precision as Precision) &&
    typeof d.circa === 'boolean'
  );
}

/** Negative when `a` is earlier, positive when later, 0 on the same first day. */
export const compareDates = (a: WorldDate, b: WorldDate): number => a.day - b.day;

/** Floor modulo that is never negative (for negative years and days). */
export const mod = (n: number, m: number): number => ((n % m) + m) % m;
