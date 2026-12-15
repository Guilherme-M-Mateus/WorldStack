import type { Role } from './app.js';

/**
 * Server document names always start with the world id, so every document belongs to exactly one world:
 * `<world>/index`, `<world>/gm-index`, `<world>/entity/<id>`, `<world>/entity/<id>/gm`, `<world>/known/<user>`,
 * `<world>/journal`, `<world>/notes/<user>` (features spec §A).
 */
export type DocKind = 'index' | 'gm-index' | 'entity' | 'entity-gm' | 'known' | 'journal' | 'notes';

export interface DocName {
  world: string;
  kind: DocKind;
  /** Entity id for entity docs, user id for known/notes docs. */
  id?: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PATTERNS: [RegExp, DocKind][] = [
  [new RegExp(`^(${UUID})/index$`), 'index'],
  [new RegExp(`^(${UUID})/gm-index$`), 'gm-index'],
  [new RegExp(`^(${UUID})/entity/(${UUID})$`), 'entity'],
  [new RegExp(`^(${UUID})/entity/(${UUID})/gm$`), 'entity-gm'],
  [new RegExp(`^(${UUID})/known/(${UUID})$`), 'known'],
  [new RegExp(`^(${UUID})/journal$`), 'journal'],
  [new RegExp(`^(${UUID})/notes/(${UUID})$`), 'notes'],
];

export function parseDocName(name: string): DocName | null {
  for (const [re, kind] of PATTERNS) {
    const m = re.exec(name);
    if (m) return m[2] ? { world: m[1]!, kind, id: m[2] } : { world: m[1]!, kind };
  }
  return null;
}

/**
 * What a member may do with a document. `'own'`: read, and write only while the member is listed as an owner of the
 * entity in the world index — checked on every incoming update, so taking a character away applies at once.
 */
export type Access = 'write' | 'own' | 'read' | null;

export function docAccess(role: Role, userId: string, doc: DocName, opts: { notesShared?: boolean } = {}): Access {
  const self = doc.id === userId;
  if (role === 'owner' || role === 'gm') {
    if (doc.kind === 'notes') return self ? 'write' : opts.notesShared ? 'read' : null;
    return 'write';
  }
  if (role === 'player') {
    switch (doc.kind) {
      case 'index':
        return 'read';
      case 'entity':
        return 'own';
      case 'known':
        return self ? 'read' : null; // reveals are written by GMs
      case 'journal':
        return 'write';
      case 'notes':
        return self ? 'write' : null;
      default:
        return null; // gm-index, entity-gm: secrets never reach players
    }
  }
  // viewer
  return doc.kind === 'index' || doc.kind === 'entity' || doc.kind === 'journal' ? 'read' : null;
}
