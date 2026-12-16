import { expect, it } from 'vitest';
import { imageSize } from '../src/image-size.js';

const ascii = (text: string) => [...text].map(c => c.charCodeAt(0));
const webp = ascii('RIFF....WEBP');
const headers: [string, number[], number, number][] = [
  ['PNG', [137, ...ascii('PNG\r\n\x1a\n'), 0, 0, 0, 13, ...ascii('IHDR'), 0, 1, 0, 2, 0, 0, 1, 1], 65538, 257],
  ['GIF87a', [...ascii('GIF87a'), 2, 1, 3, 0], 258, 3],
  ['GIF89a', [...ascii('GIF89a'), 4, 0, 5, 1], 4, 261],
  ['JPEG', [255, 216, 255, 192, 0, 17, 8, 0, 3, 1, 2], 258, 3],
  ['progressive JPEG', [255, 216, 255, 224, 0, 4, 1, 2, 255, 1, 255, 255, 196, 0, 2, 255, 194, 0, 7, 8, 1, 0, 0, 5], 5, 256],
  ['VP8', [...webp, ...ascii('VP8 ....'), 0, 0, 0, 157, 1, 42, 4, 128, 5, 64], 4, 5],
  ['VP8L', [...webp, ...ascii('VP8L....'), 47, 2, 64, 1, 0], 3, 6],
  ['VP8X', [...webp, ...ascii('VP8X........'), 1, 0, 1, 2, 1, 0], 65538, 259],
];
it.each(headers)('reads %s from a byte slice and rejects truncated headers', (_, header, width, height) => {
  const bytes = Uint8Array.from([0, ...header]).subarray(1);
  expect(imageSize(bytes)).toEqual({ width, height });
  for (let i = 0; i < bytes.length; i++) expect(imageSize(bytes.subarray(0, i))).toBeNull();
});
it('rejects garbage, zero dimensions and malformed JPEG segments', () => {
  for (const bytes of [[], [9, 8, 7], [...ascii('GIF89a'), 0, 0, 2, 0], [255, 216, 255, 224, 0, 1], [255, 216, 255, 218]])
    expect(imageSize(Uint8Array.from(bytes))).toBeNull();
});
