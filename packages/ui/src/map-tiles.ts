import * as L from 'leaflet';
import { TILE_SIZE, tileLevels, type MapBase } from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

type Tiles = NonNullable<Extract<MapBase, { kind: 'image' }>['tiles']>;

export async function makeTiles(image: HTMLImageElement, world: WorldStore, active: () => boolean) {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (Math.max(width, height) <= 2048) return;
  if (Math.max(width, height) > 65536 || width * height > 128 * 1024 * 1024)
    throw Error('Map images must fit within 65,536 pixels per side and 128 megapixels.');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TILE_SIZE;
  const ctx = canvas.getContext('2d')!;
  const hashes: string[][] = [];
  for (const { scale, cols, rows } of tileLevels(width, height)) {
    const level: string[] = [];
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        if (!active()) return;
        const size = TILE_SIZE * scale;
        ctx.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
        ctx.drawImage(image, x * size, y * size, size, size, 0, 0, TILE_SIZE, TILE_SIZE);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
        if (!blob) throw Error('Could not create map tile');
        if (!active()) return;
        level.push(await world.putAsset(new Uint8Array(await blob.arrayBuffer()), 'png'));
      }
    hashes.push(level);
  }
  return { width, height, hashes };
}

export function addTiles(map: L.Map, tiles: Tiles, world: WorldStore, bounds: L.LatLngBounds) {
  const levels = tileLevels(tiles.width, tiles.height);
  class ImageTiles extends L.GridLayer {
    createTile({ x, y, z }: L.Coords, done: L.DoneCallback) {
      const tile = new Image();
      const { cols } = levels[-z]!;
      const hash = tiles.hashes[-z]![y * cols + x]!;
      world
        .readAsset(hash)
        .then((bytes) => {
          if (!tile.parentNode) return;
          const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
          tile.onload = tile.onerror = () => {
            URL.revokeObjectURL(url);
            done(tile.naturalWidth ? undefined : Error('Unreadable tile'), tile);
          };
          tile.src = url;
        })
        .catch((e) => done(e, tile));
      return tile;
    }
  }
  return new ImageTiles({
    bounds,
    noWrap: true,
    tileSize: TILE_SIZE,
    minZoom: -10,
    maxZoom: 5,
    minNativeZoom: 1 - levels.length,
    maxNativeZoom: 0,
  }).addTo(map);
}
