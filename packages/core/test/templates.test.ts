import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { DEFAULT_TEMPLATES, installDefaultTemplates, listTypes } from '../src/index.js';

describe('default templates', () => {
  it('installs every template as a valid type', () => {
    const index = new Y.Doc();
    const types = installDefaultTemplates(index);
    expect(types.map((t) => t.name)).toEqual(DEFAULT_TEMPLATES.map((t) => t.name));
    expect(listTypes(index)).toHaveLength(DEFAULT_TEMPLATES.length);
  });
});
