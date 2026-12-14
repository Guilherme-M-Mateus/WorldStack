import { describe, expect, it } from 'vitest';
import { Queue } from '../src/index.js';

describe('Queue', () => {
  it('runs tasks in order even when earlier ones are slower', async () => {
    const q = new Queue();
    const seen: number[] = [];
    q.push(async () => {
      await new Promise((r) => setTimeout(r, 10));
      seen.push(1);
    });
    q.push(async () => {
      seen.push(2);
    });
    await q.flush();
    expect(seen).toEqual([1, 2]);
  });

  it('keeps running after a failure, reports it once on flush and to onError', async () => {
    const reported: unknown[] = [];
    const q = new Queue((e) => reported.push(e));
    const seen: string[] = [];
    q.push(async () => {
      throw new Error('disk full');
    });
    q.push(async () => {
      seen.push('after');
    });
    await expect(q.flush()).rejects.toThrow('disk full');
    expect(seen).toEqual(['after']);
    expect(reported).toHaveLength(1);
    await expect(q.flush()).resolves.toBeUndefined();
  });

  it('idle waits for queued tasks without consuming errors', async () => {
    const q = new Queue();
    let done = false;
    q.push(async () => {
      await new Promise((r) => setTimeout(r, 5));
      done = true;
      throw new Error('boom');
    });
    await q.idle();
    expect(done).toBe(true);
    await expect(q.flush()).rejects.toThrow('boom');
  });

  it('idle and flush also wait for tasks queued by running tasks', async () => {
    const q = new Queue();
    const seen: string[] = [];
    q.push(async () => {
      seen.push('outer');
      q.push(async () => {
        await new Promise((r) => setTimeout(r, 5));
        seen.push('inner');
      });
    });
    await q.idle();
    expect(seen).toEqual(['outer', 'inner']);
  });
});
