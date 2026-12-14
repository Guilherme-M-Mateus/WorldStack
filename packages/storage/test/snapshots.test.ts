import { describe, expect, it } from 'vitest';
import { snapshotName, snapshotTime, snapshotsToKeep } from '../src/index.js';

const DAY = 86_400_000;

describe('snapshot names', () => {
  it('round-trips a timestamp', () => {
    const at = new Date('2026-12-14T10:30:05.123Z');
    expect(snapshotName(at)).toBe('2026-12-14T10-30-05-123Z.sqlite');
    expect(snapshotTime(snapshotName(at))).toEqual(at);
    expect(snapshotTime('notes.txt')).toBeUndefined();
  });
});

describe('snapshotsToKeep', () => {
  it('keeps the newest per day for 7 days plus the newest per week for 4 weeks', () => {
    const now = new Date('2026-12-14T12:00:00Z').getTime(); // a Monday
    const names: string[] = [];
    for (let d = 0; d < 60; d++) {
      names.push(snapshotName(new Date(now - d * DAY)));
      names.push(snapshotName(new Date(now - d * DAY - 3_600_000))); // an older one the same day
    }
    const keep = snapshotsToKeep(names);
    const days = [...keep].map((n) => snapshotTime(n)!.toISOString().slice(0, 10)).sort();
    // 7 most recent days, plus the newest of the 4 most recent weeks (3 earlier weeks beyond this one)
    expect(days).toEqual([
      '2026-11-29', '2026-12-06', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14',
    ].sort());
    expect(keep.size).toBe(9);
    for (const n of keep) expect(snapshotTime(n)!.getUTCHours()).toBe(12); // never the older same-day copy
  });

  it('keeps everything when there are few snapshots, and never deletes unknown files', () => {
    const names = [snapshotName(new Date('2026-12-14T00:00:00Z')), 'manual-backup.sqlite'];
    expect(snapshotsToKeep(names)).toEqual(new Set(names));
  });
});
