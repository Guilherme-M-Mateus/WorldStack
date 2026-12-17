import { expect, test } from 'vitest';
import { buildGrid, findCell } from '../src/geo/grid.js';
import { H, W } from '../src/geo/types.js';

test('grid is deterministic, covers the canvas and has symmetric neighbours', () => {
  const g = buildGrid(42, 10000), again = buildGrid(42, 10000);
  expect(g.n).toBeGreaterThan(9000);
  expect(again.vx).toEqual(g.vx);
  const total = g.area.reduce((a, b) => a + b, 0);
  expect(Math.abs(total - W * H) / (W * H)).toBeLessThan(1e-9);
  for (let i = 0; i < g.n; i += 97)
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      expect([...g.adj.subarray(g.start[j]!, g.start[j + 1]!)]).toContain(i);
    }
  expect(findCell(g, g.x[1234]!, g.y[1234]!)).toBe(1234);
});
