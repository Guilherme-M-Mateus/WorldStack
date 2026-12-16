// packages/ai/src/table/encounter.ts
/** XP budget per character by level: [low, moderate, high] (SRD 5.2, Combat Encounters). */
export const BUDGET: Record<number, [number, number, number]> = {
  1: [50, 75, 100], 2: [100, 150, 200], 3: [150, 225, 400], 4: [250, 375, 500], 5: [500, 750, 1100],
  6: [600, 1000, 1400], 7: [750, 1300, 1700], 8: [1000, 1700, 2100], 9: [1300, 2000, 2600], 10: [1600, 2300, 3100],
  11: [1900, 2900, 4100], 12: [2200, 3700, 4700], 13: [2600, 4200, 5400], 14: [2900, 4900, 6200], 15: [3300, 5400, 7800],
  16: [3800, 6100, 9800], 17: [4500, 7200, 11700], 18: [5000, 8700, 14200], 19: [5500, 10700, 17200], 20: [6400, 13200, 22000],
};
export type Difficulty = 'below low' | 'low' | 'moderate' | 'high' | 'beyond high';
export interface MonsterGroup {
  xp: number;
  cr: number;
  count: number;
}
export interface Rating {
  total: number;
  budget: { low: number; moderate: number; high: number };
  difficulty: Difficulty;
  notes: string[];
}

const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

export function rateEncounter(levels: number[], monsters: MonsterGroup[]): Rating {
  if (!levels.length) throw new Error('Set up the party first (Assistant → Party).');
  const budget = { low: 0, moderate: 0, high: 0 };
  for (const level of levels) {
    const row = BUDGET[level];
    if (!row) throw new Error(`Character level ${level} must be between 1 and 20.`);
    budget.low += row[0];
    budget.moderate += row[1];
    budget.high += row[2];
  }
  const total = monsters.reduce((sum, m) => sum + m.xp * m.count, 0);
  // The band the total reaches: [low/2, low] low, (low, moderate] moderate, (moderate, high] high.
  const difficulty: Difficulty =
    total > budget.high ? 'beyond high'
    : total > budget.moderate ? 'high'
    : total > budget.low ? 'moderate'
    : total >= budget.low / 2 ? 'low'
    : 'below low';
  const notes: string[] = [];
  const creatures = monsters.reduce((n, m) => n + m.count, 0);
  if (creatures > levels.length * 2) notes.push('More than two creatures per character: include fragile ones that drop quickly.');
  const average = levels.reduce((a, b) => a + b, 0) / levels.length;
  if (monsters.some((m) => m.cr > average)) notes.push('A creature above the party level can take a character out in one action.');
  if (monsters.length > 3) notes.push(`${WORDS[monsters.length] ?? monsters.length} different stat blocks are a lot to run at once.`);
  return { total, budget, difficulty, notes };
}

export function cellsForSize(size: string | null | undefined): number {
  return ({ large: 2, huge: 3, gargantuan: 4 } as Record<string, number>)[size ?? ''] ?? 1;
}
