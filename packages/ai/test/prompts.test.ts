// packages/ai/test/prompts.test.ts
import { expect, it } from 'vitest';
import { worldPrompt } from '../src/prompts.js';
import { defaultSettings } from '../src/settings.js';

it('describes the world and the rules of engagement', () => {
  const p = worldPrompt({ world: 'Ashfall', date: '3 Frostmoon 1203', open: 'Baron Velk', canPropose: true });
  expect(p).toContain('"Ashfall"');
  expect(p).toContain('3 Frostmoon 1203');
  expect(p).toContain('Baron Velk');
  expect(p).toContain('propose_');
  expect(p).toContain('Group related changes');
  expect(p).toContain('Prefer propose_fields and propose_page');
  expect(p).toMatch(/read_map.*propose_pins.*fractions.*top left.*visible to players/);
  expect(p).toContain('Never claim a change was made');
  expect(worldPrompt({ world: 'Ashfall', canPropose: false })).toContain('cannot propose');
});

it('defaults to Claude Opus 5.5 with a large output budget, and small budgets for local servers', () => {
  expect(defaultSettings('anthropic')).toEqual({ creative: 'claude-opus-5-5', precise: 'claude-opus-5-5', maxTokens: 64000 });
  expect(defaultSettings('openai').maxTokens).toBe(4096);
});
