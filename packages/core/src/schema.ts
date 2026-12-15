import { v7 } from 'uuid';
import type { Range } from './time.js';

/** Bump when the on-disk/Yjs layout changes; newer worlds open read-only in older apps. */
export const SCHEMA_VERSION = 2;

export type FieldKind = 'text' | 'number' | 'date' | 'boolean' | 'select' | 'link' | 'image' | 'list';

export const FIELD_KINDS: readonly FieldKind[] = ['text', 'number', 'date', 'boolean', 'select', 'link', 'image', 'list'];

// Field options, link/list values and entry owners are plain last-writer-wins values in v1, stored and read as
// copies (Yjs keeps the given object). Concurrent additions to the same multi-valued field can lose one; switch to
// Y.Array if that proves a problem.
export interface FieldOptions {
  /** select: allowed values */
  choices?: string[];
  /** link, select or image: allow multiple values */
  many?: boolean;
  /** link: restrict targets to these type ids */
  allowedTypes?: string[];
}

export interface FieldDef {
  id: string;
  label: string;
  kind: FieldKind;
  options: FieldOptions;
  /** Value lives in the entity's GM doc (features spec §A). */
  gmOnly: boolean;
}

export interface TypeDef {
  id: string;
  name: string;
  icon: string;
  color: string;
  fields: FieldDef[];
}

export interface IndexEntry {
  id: string;
  typeId: string;
  name: string;
  updated: number;
  owners: string[];
  /** When the entity exists in-world (born → died, founded → dissolved, an event's span). Absent: timeless. */
  exists?: Range;
}

export type NewFieldDef = Omit<FieldDef, 'id' | 'options' | 'gmOnly'> & Partial<Pick<FieldDef, 'options' | 'gmOnly'>>;
export type NewTypeDef = Omit<TypeDef, 'id' | 'fields'> & { fields: NewFieldDef[] };

export class ValidationError extends Error {
  override name = 'ValidationError';
}

export const newId = (): string => v7();
