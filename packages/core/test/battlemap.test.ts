import { describe, expect, it } from 'vitest';
import { gridPath, isBattleMap, snap, type BattleGrid, type BattleMap } from '../src/index.js';

const valid = (): BattleMap => ({
  id: 'b1',
  name: 'Dockside',
  image: 'a'.repeat(64),
  tags: ['docks', 'night'],
  grid: { kind: 'square', size: 70, x: 0, y: 0, feet: 5 },
  tokens: [
    { id: 't1', label: 'Goblin', x: 35, y: 35, cells: 1, color: '#a3392f', ref: { kind: 'statblock', id: 'srd_goblin' } },
    { id: 't2', label: 'Aria', x: 105, y: 35, cells: 1, color: '#2f5fa3' },
  ],
});

describe('isBattleMap', () => {
  it('accepts a complete map, with or without a grid', () => {
    expect(isBattleMap(valid())).toBe(true);
    expect(isBattleMap({ ...valid(), grid: null, tokens: [] })).toBe(true);
  });

  it('accepts a token image hash and rejects a bad one', () => {
    const m = valid();
    m.tokens[0] = { ...m.tokens[0]!, image: 'b'.repeat(64) };
    expect(isBattleMap(m)).toBe(true);
    m.tokens[0] = { ...m.tokens[0]!, image: '../x.png' };
    expect(isBattleMap(m)).toBe(false);
  });

  it('rejects malformed maps', () => {
    const bad: unknown[] = [
      { ...valid(), image: '../secret.png' },
      { ...valid(), extra: true },
      { ...valid(), name: '' },
      { ...valid(), tags: ['x'.repeat(41)] },
      { ...valid(), grid: { kind: 'octagon', size: 70, x: 0, y: 0, feet: 5 } },
      { ...valid(), grid: { kind: 'hex', size: 4, x: 0, y: 0, feet: 5 } },
      { ...valid(), tokens: [valid().tokens[0], valid().tokens[0]] },
      { ...valid(), tokens: [{ ...valid().tokens[1], cells: 7 }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], cells: 1.5 }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], color: 'red' }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], x: -1 }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], ref: { kind: 'spell', id: 'x' } }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], hidden: true }] },
      null,
      [],
    ];
    for (const value of bad) expect(isBattleMap(value)).toBe(false);
  });
});

describe('snap', () => {
  const square: BattleGrid = { kind: 'square', size: 10, x: 0, y: 0, feet: 5 };
  const hex: BattleGrid = { kind: 'hex', size: 10, x: 0, y: 0, feet: 5 };
  const r = 10 / Math.sqrt(3);

  it('leaves points alone without a grid', () => {
    expect(snap(null, 13.2, 7.9)).toEqual([13.2, 7.9]);
  });

  it('snaps odd-sized tokens to square centres and even-sized tokens to corners', () => {
    expect(snap(square, 13, 9)).toEqual([15, 5]);
    expect(snap(square, 13, 9, 3)).toEqual([15, 5]);
    expect(snap(square, 13, 9, 2)).toEqual([10, 10]);
    // cells start at x = 3 and y = -2, so (13, 9) is in the cell centred on (18, 13)
    expect(snap({ ...square, x: 3, y: -2 }, 13, 9)).toEqual([18, 13]);
  });

  it('snaps to the nearest pointy-top hex centre', () => {
    // row 0 centres: (5, r), (15, r); row 1 (shifted): (10, 2.5r), (20, 2.5r)
    const near = ([x, y]: [number, number], ex: number, ey: number) => {
      expect(x).toBeCloseTo(ex, 9);
      expect(y).toBeCloseTo(ey, 9);
    };
    near(snap(hex, 5, r), 5, r);
    near(snap(hex, 6, r + 1), 5, r);
    near(snap(hex, 11, 2.5 * r - 1), 10, 2.5 * r);
    near(snap(hex, 19, 2.5 * r), 20, 2.5 * r);
    // every result is a centre, and no centre is nearer than the one returned
    for (const [x, y] of [[0, 0], [7.3, 12.1], [33, 41], [2, 9]] as const) {
      const [cx, cy] = snap(hex, x, y);
      expect(Math.hypot(cx - x, cy - y)).toBeLessThanOrEqual(r + 1e-9);
    }
  });
});

describe('gridPath', () => {
  it('draws square grid lines across the image', () => {
    const d = gridPath({ kind: 'square', size: 50, x: 0, y: 0, feet: 5 }, 100, 100);
    for (const line of ['M0 0V100', 'M50 0V100', 'M100 0V100', 'M0 0H100', 'M0 50H100', 'M0 100H100'])
      expect(d).toContain(line);
  });

  it('draws one closed outline per hex cell covering the image', () => {
    const d = gridPath({ kind: 'hex', size: 50, x: 0, y: 0, feet: 5 }, 100, 100);
    expect(d.split('Z').length - 1).toBeGreaterThanOrEqual(6);
  });

  it('gives up on grids too dense to draw', () => {
    expect(gridPath({ kind: 'hex', size: 8, x: 0, y: 0, feet: 5 }, 10_000, 10_000)).toBe('');
    expect(gridPath(null, 100, 100)).toBe('');
  });
});
