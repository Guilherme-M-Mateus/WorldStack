import { isWorldDate } from './dates.js';
import type { WorldDate } from './dates.js';
import type { FieldDef } from './schema.js';
import { isTimeline } from './time.js';
import { validateFieldValue } from './validate.js';

export type Conversion = { ok: true; value: unknown } | { ok: false };

/** Reads and writes dates as text in the world's default calendar; without it, dates don't convert to or from text. */
export interface DateText {
  parse(text: string): WorldDate | undefined;
  format(date: WorldDate): string;
}

const toText = (v: unknown, dates?: DateText): string | undefined => {
  if (typeof v === 'string') return v;
  if (isWorldDate(v)) return dates?.format(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join(', ');
  return undefined;
};

/**
 * Convert a stored value to fit `to`. Never guesses: anything ambiguous returns { ok: false },
 * and the caller keeps the original value and flags it (foundation spec §2).
 */
export function convertValue(value: unknown, fromKind: FieldDef['kind'], to: FieldDef, dates?: DateText): Conversion {
  if (isTimeline(value)) {
    const timeline = [];
    for (const e of value.timeline) {
      const r = convertValue(e.value, fromKind, to, dates);
      if (!r.ok || r.value === null) return { ok: false };
      timeline.push({ ...e, value: r.value });
    }
    return { ok: true, value: { timeline } };
  }
  if (value === null || value === undefined) return { ok: true, value: null };
  // link and image hold ids/hashes that mean nothing as other kinds, and vice versa
  if ((fromKind === 'link' || fromKind === 'image' || to.kind === 'link' || to.kind === 'image') && fromKind !== to.kind) {
    return { ok: false };
  }
  let out: unknown;
  switch (to.kind) {
    case 'text':
      out = toText(value, dates);
      break;
    case 'date': {
      // only text parses into dates (older worlds stored dates as text); a number or list would be a guess
      out = isWorldDate(value) ? value : typeof value === 'string' ? dates?.parse(value) : undefined;
      break;
    }
    case 'number': {
      const s = typeof value === 'string' ? value.trim() : '';
      out = typeof value === 'number' ? value : /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : undefined;
      break;
    }
    case 'boolean': {
      const s = String(value).trim().toLowerCase();
      out = ['true', 'yes', '1'].includes(s) ? true : ['false', 'no', '0'].includes(s) ? false : undefined;
      break;
    }
    case 'select':
      out = toText(value, dates);
      break;
    case 'list': {
      const text = Array.isArray(value) ? undefined : toText(value, dates);
      out = Array.isArray(value) ? value : text?.split(',').map((s) => s.trim()).filter(Boolean);
      break;
    }
    default:
      out = value; // link → link, image → image
  }
  return out !== undefined && validateFieldValue(to, out) === null ? { ok: true, value: out } : { ok: false };
}
