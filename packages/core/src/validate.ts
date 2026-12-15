import { isWorldDate } from './dates.js';
import type { FieldDef } from './schema.js';
import { MAX_TIMELINE_ENTRIES, isTimeline } from './time.js';

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * Returns an error message, or null when `value` is valid for `field`. `null` always clears a field.
 * Any field may instead hold a timeline (features spec §T); every entry's value must then be valid and non-empty.
 */
export function validateFieldValue(field: FieldDef, value: unknown): string | null {
  if (value === null) return null;
  if (isTimeline(value)) {
    if (value.timeline.length > MAX_TIMELINE_ENTRIES) return `can hold at most ${MAX_TIMELINE_ENTRIES} dated values`;
    for (const e of value.timeline) {
      const err = e.value === null ? 'timeline values cannot be empty' : validatePlain(field, e.value);
      if (err) return err;
    }
    return null;
  }
  return validatePlain(field, value);
}

function validatePlain(field: FieldDef, value: unknown): string | null {
  if (field.options.many && (field.kind === 'image' || field.kind === 'select')) {
    if (!isStringArray(value) || new Set(value).size !== value.length) return 'must be a list of unique values';
    const single = { ...field, options: { ...field.options, many: false } };
    for (const item of value) {
      const error = validatePlain(single, item);
      if (error) return error;
    }
    return null;
  }
  switch (field.kind) {
    case 'text':
      return typeof value === 'string' ? null : 'must be text';
    case 'date':
      return isWorldDate(value) ? null : 'must be a date';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a finite number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'select':
      return typeof value === 'string' && (field.options.choices ?? []).includes(value)
        ? null
        : `must be one of: ${(field.options.choices ?? []).join(', ')}`;
    case 'link':
      if (!isStringArray(value)) return 'must be a list of entity ids';
      return !field.options.many && value.length > 1 ? 'allows only one link' : null;
    case 'image':
      return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? null : 'must be an asset sha256 hash';
    case 'list':
      return isStringArray(value) ? null : 'must be a list of text';
  }
}
