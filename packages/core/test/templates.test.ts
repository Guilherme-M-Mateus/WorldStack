import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { DEFAULT_TEMPLATES, getType, installDefaultTemplates, listTypes } from '../src/index.js';

describe('default templates', () => {
  it('installs every template as a valid type', () => {
    const index = new Y.Doc();
    const types = installDefaultTemplates(index);
    expect(types.map((t) => t.name)).toEqual(DEFAULT_TEMPLATES.map((t) => t.name));
    expect(listTypes(index)).toHaveLength(DEFAULT_TEMPLATES.length);
  });

  it('does nothing when the world already has types', () => {
    const index = new Y.Doc();
    installDefaultTemplates(index);
    expect(installDefaultTemplates(index)).toEqual([]);
    expect(listTypes(index)).toHaveLength(DEFAULT_TEMPLATES.length);
  });

  it('does not share option objects between templates and the doc', () => {
    const index = new Y.Doc();
    const types = installDefaultTemplates(index);
    const i = types[0]!.fields.findIndex((f) => f.kind === 'select');
    const template = DEFAULT_TEMPLATES[0]!.fields[i]!.options!.choices!;
    const before = [...template];
    template.push('Ghost');
    expect(getType(index, types[0]!.id)!.fields[i]!.options.choices).toEqual(before);
    template.pop();
    getType(index, types[0]!.id)!.fields[i]!.options.choices!.push('Ghost');
    expect(getType(index, types[0]!.id)!.fields[i]!.options.choices).toEqual(before);
    expect(template).toEqual(before);
  });
});
