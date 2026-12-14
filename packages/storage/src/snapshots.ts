/** Snapshot file names are UTC timestamps, e.g. 2026-12-14T10-30-00-000Z.sqlite, so they sort by time. */
export function snapshotName(at: Date): string {
  return `${at.toISOString().replace(/:/g, '-').replace('.', '-')}.sqlite`;
}

export function snapshotTime(name: string): Date | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.sqlite$/.exec(name);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : undefined;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
/** Monday (UTC) of the date's week. */
const weekKey = (d: Date) => dayKey(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000));

/**
 * Retention: the newest snapshot of each of the 7 most recent days that have one,
 * plus the newest of each of the 4 most recent weeks that have one. Unparseable names are kept.
 */
export function snapshotsToKeep(names: readonly string[]): Set<string> {
  const dated = names
    .map((name) => ({ name, at: snapshotTime(name) }))
    .filter((s): s is { name: string; at: Date } => s.at !== undefined)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const keep = new Set(names.filter((n) => snapshotTime(n) === undefined));
  const newestPer = (key: (d: Date) => string, count: number) => {
    const seen = new Set<string>();
    for (const s of dated) {
      const k = key(s.at);
      if (seen.has(k)) continue;
      seen.add(k);
      keep.add(s.name);
      if (seen.size === count) break;
    }
  };
  newestPer(dayKey, 7);
  newestPer(weekKey, 4);
  return keep;
}
