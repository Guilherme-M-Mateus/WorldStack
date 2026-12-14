import * as Y from 'yjs';
import { entityBody } from './entity.js';
import { ValidationError } from './schema.js';
import { inRange, isRange } from './time.js';
import type { Range, Resolve } from './time.js';

/** Top-level body blocks may carry a `when` range; outside it they are hidden at that date (features spec §T). */
const WHEN = 'when';

export function blockRange(block: Y.XmlElement): Range | undefined {
  const r: unknown = block.getAttribute(WHEN);
  return isRange(r) ? structuredClone(r) : undefined;
}

/** Dates a top-level block of an entity body; null makes it timeless again. */
export function setBlockRange(block: Y.XmlElement, range: Range | null): void {
  // XmlElement extends XmlFragment, so compare with the body itself to accept only top-level blocks
  if (block.doc === null || block.parent !== entityBody(block.doc)) {
    throw new ValidationError('Only top-level blocks of an entity body can be dated');
  }
  if (range === null) block.removeAttribute(WHEN);
  else if (!isRange(range)) throw new ValidationError('Not a valid date range');
  // Yjs XML attributes are typed as strings but store any JSON value
  else block.setAttribute(WHEN, structuredClone(range) as unknown as string);
}

/**
 * The top-level nodes of an entity's body that are visible at `day`. Only elements can be dated, so anything else
 * at the top level (bare text) is timeless and always visible.
 */
export function visibleBlocks(doc: Y.Doc, day: number, resolve: Resolve): (Y.XmlElement | Y.XmlText | Y.XmlHook)[] {
  return entityBody(doc)
    .toArray()
    .filter((b) => !(b instanceof Y.XmlElement) || inRange(blockRange(b), day, resolve));
}
