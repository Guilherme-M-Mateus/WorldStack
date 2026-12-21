import { expect, test } from 'vitest';
import { buildingNames } from '../src/city/index.js';

test('city names are seeded and unique even for repeated kinds', () => {
  function names(seed: number) {
    const next = buildingNames(seed, 'medieval');
    return Array.from({ length: 100 }, () => next('inn'));
  }
  expect(names(2)).toEqual(names(2));
  expect(names(2)).not.toEqual(names(3));
  expect(new Set(names(2)).size).toBe(100);
});
