import { generate, pack, unpack, replay, derive, render } from '@worldstack/core/terrain-v1';
import type { TerrainParams, Climate, Biome, Stroke } from '@worldstack/core';

type Job =
  | { params: TerrainParams; sketch?: Uint8Array }
  | {
      params: TerrainParams;
      bytes: Uint8Array;
      strokes: Stroke[];
      climate: Climate;
      table: Biome[];
      atlas: boolean;
      compact: boolean;
    };
self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    if (!('bytes' in job)) {
      self.postMessage({ asset: await pack(generate(job.params, job.sketch)) });
      return;
    }
    const w = job.params.width;
    const field = replay(await unpack(job.bytes, w), w, job.strokes);
    const asset = job.compact ? await pack(field) : undefined;
    const t = derive(field, job.params, job.climate, job.table);
    const pixels = render(t, w, job.table, job.atlas);
    const result = { t, pixels, asset };
    self.postMessage(result, {
      transfer: [
        pixels.buffer,
        ...Object.values(t).flatMap((a) => (typeof a === 'number' ? [] : [a.buffer])),
      ],
    });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
