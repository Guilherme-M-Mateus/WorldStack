import { buildGrid, derive, generateHeights, packHeights, render, unpackHeights } from '@worldstack/core/geo';
import type { Climate, Edit, Plane, TerrainParams } from '@worldstack/core';

type Job =
  | { params: TerrainParams }
  | { params: TerrainParams; bytes: Uint8Array; edits: Edit[]; climate: Climate; plane: Plane };

self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    if (!('bytes' in job)) {
      self.postMessage({ asset: await packHeights(generateHeights(job.params)) });
      return;
    }
    const g = buildGrid(job.params.seed, job.params.cells);
    const w = derive(job.params, await unpackHeights(job.bytes, g.n), job.edits, job.climate, g, job.plane);
    const layers = render(w);
    // The grid and per-cell fields go back for hover and tools; the main thread never re-derives.
    const { plates: _, icons: __, ...world } = w;
    const buffers = [...Object.values(g), ...Object.values(world)].flatMap((a) =>
      ArrayBuffer.isView(a) ? [a.buffer as ArrayBuffer] : [],
    );
    self.postMessage({ layers, world }, { transfer: buffers });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
