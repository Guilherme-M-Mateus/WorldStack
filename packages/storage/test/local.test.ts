// packages/storage/test/local.test.ts
import { expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@worldstack/core';
import { StorageError, WorldStore } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const quiet = { snapshotOnOpen: false };

it('keeps local rows per kind across reopen and refuses bad input', async () => {
  const dir = await tempDir();
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  await world.putLocal('proposal', 'p1', { a: 1 });
  await world.putLocal('proposal', 'p2', { a: 2 });
  await world.putLocal('history', 'h1', ['x']);
  await world.putLocal('proposal', 'p1', { a: 3 });
  await expect(world.putLocal('Bad Kind', 'x', 1)).rejects.toThrow(StorageError);
  await expect(world.putLocal('proposal', 'big', 'x'.repeat(1_100_000))).rejects.toThrow(StorageError);
  await world.close();

  const again = await WorldStore.open(dir, nodePlatform, quiet);
  expect(await again.listLocal('proposal')).toEqual([{ a: 3 }, { a: 2 }]);
  await again.deleteLocal('proposal', 'p1');
  expect(await again.listLocal('proposal')).toEqual([{ a: 2 }]);
  expect(await again.listLocal('history')).toEqual([['x']]);
  again.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
  await again.close();

  const ro = await WorldStore.open(dir, nodePlatform, quiet);
  await expect(ro.putLocal('proposal', 'p3', {})).rejects.toThrow(StorageError);
  await ro.close();
});
