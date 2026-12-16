// packages/ai/src/table/place.ts
import { snap, type BattleGrid, type BattleToken } from '@worldstack/core';

export interface Placement {
  label: string;
  count: number;
  cells: number;
  statblock: string;
}
const COLORS = ['#a3392f', '#8a6d2f', '#6b3fa3', '#2f7a7a'];

/** Lays creatures out in a loose block in the right third of the map; the GM drags them where they belong. */
export function placeTokens(grid: BattleGrid | null, width: number, height: number, groups: Placement[], newId: () => string): BattleToken[] {
  const step = grid?.size ?? Math.max(24, Math.min(width, height) / 20);
  const left = width * (2 / 3);
  const columns = Math.max(1, Math.floor((width - left) / (step * 1.5)));
  const out: BattleToken[] = [];
  const used = new Set<string>();
  let slot = 0;
  groups.forEach((g, gi) => {
    for (let n = 1; n <= g.count; n++) {
      let x = 0;
      let y = 0;
      do {
        const col = slot % columns;
        const row = Math.floor(slot / columns);
        slot++;
        [x, y] = snap(grid, left + step * (0.75 + col * 1.5), step * (0.75 + row * 1.5), g.cells);
        x = Math.min(Math.max(x, 0), width);
        y = Math.min(Math.max(y, 0), height);
      } while (used.has(`${x},${y}`) && slot < 10_000);
      used.add(`${x},${y}`);
      out.push({ id: newId(), label: g.count > 1 ? `${g.label} ${n}` : g.label, x, y, cells: g.cells, color: COLORS[gi % COLORS.length]!, ref: { kind: 'statblock', id: g.statblock } });
    }
  });
  return out;
}
