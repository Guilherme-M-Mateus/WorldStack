import { expect, test } from 'vitest';
import { buildGrid, findCell } from '../src/geo/grid.js';
import { borders, outline, render } from '../src/geo/render.js';
import { H, W, biomes, defaultPlane, type World } from '../src/geo/types.js';

function island(count: number): World {
  const grid = buildGrid(7, count), { n, x, y, start, adj } = grid;
  const bytes = () => new Uint8Array(n), floats = () => new Float32Array(n);
  const ids = () => new Int32Array(n).fill(-1);
  const h = floats(), water = bytes(), biome = bytes(), coast = new Int8Array(n);
  const river = ids(), lake = ids(), to = ids(), q = floats();
  for (let i = 0; i < n; i++) {
    h[i] = 4400 - 10 * Math.hypot(x[i]! - W/2, y[i]! - H/2);
    water[i] = Number(h[i]! < 0);
    biome[i] = water[i] ? 255 : x[i]! < W/2 ? 6 : 9;
  }
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let k = start[i]!; k < start[i+1]!; k++) {
      if (water[i] === water[adj[k]!]) continue;
      coast[i] = water[i] ? -1 : 1;
      queue.push(i);
      break;
    }
  }
  for (const i of queue) {
    for (let k = start[i]!; k < start[i+1]!; k++) {
      const j = adj[k]!;
      if (coast[j]) continue;
      coast[j] = coast[i]! + Math.sign(coast[i]!);
      queue.push(j);
    }
  }
  const center = findCell(grid, 890, 600);
  const basin = [center, ...adj.slice(start[center], start[center]! + 4)];
  for (const i of basin) {
    lake[i] = 0;
    water[i] = 2;
    biome[i] = 255;
  }
  const cells: number[] = [];
  let i = coast.findIndex((c, j) => c === 10 && x[j]! > 1024 && y[j]! > 510);
  while (coast[i]! > 0) {
    river[i] = 0;
    cells.push(i);
    q[i] = cells.length ** 2;
    const next = adj.slice(start[i], start[i+1]).find(j => coast[j]! < coast[i]!)!;
    to[i] = next;
    i = next;
  }
  return {
    grid, h, water, biome, coast, lake, river, to, q, kmPerUnit: 1, table: biomes, plane: defaultPlane,
    lakes: [{ cells: basin, level: 2800, outlet: -1, salty: true, dry: false }],
    rivers: [{ cells, mouth: cells.at(-1)!, order: 1 }],
    icons: [900, 920, 913].map((x, i) => ({ id: 'k-pine', x, y: 450+i*8, size: 14 })),
    landmarks: [{ cell: center, kind: 'Crater lake', name: 'A & B', text: '<deep>' }],
    plates: { plate: ids(), volcanic: bytes(), boundary: floats() },
    lat: floats(), temp: floats(), amp: floats(), prec: floats(), relief: bytes(),
    fertility: bytes(), fauna: bytes(), humidity: bytes(), rainfall: bytes(),
  };
}

const world = island(10000), g = world.grid;
const center = findCell(g, W/2, H/2);

test('closed outlines preserve the frame and holes', () => {
  expect(outline(g, i => i === center)).toMatch(/^M[^MZ]+Z$/);
  const frame = outline(g, () => true);
  expect(frame.match(/L/g)).toHaveLength(3);
  expect(frame).toMatch(/^M[^MQZ]+Z$/);
  for (const corner of ['0 0', '2048 0', '2048 1024', '0 1024']) expect(frame).toContain(corner);
  const ring = outline(g, i => {
    const radius = Math.hypot(g.x[i]! - W/2, g.y[i]! - H/2);
    return radius > 100 && radius < 200;
  });
  expect(ring.match(/Z/g)).toHaveLength(2);
});

test('claim borders exclude the frame and unowned boundaries', () => {
  expect(borders(g, () => 1)).toBe('');
  expect(borders(g, i => i % 2 - 2)).toBe('');
  expect(borders(g, i => Number(g.x[i]! > W/2))).toMatch(/^M[^MZ]+$/);
  expect(borders(g, i => i === center ? 0 : -1)).toMatch(/^M[^MZ]+Z$/);
});

test('all SVG layers are finite, deterministic and escaped', () => {
  const layers = render(world);
  expect(render(world)).toEqual(layers);
  for (const svg of Object.values(layers)) {
    expect(svg.length).toBeGreaterThan(0);
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
  }
  expect(layers.land.match(/class="biome"/g)).toHaveLength(2);
  expect(layers.texture).toContain('url(#tex-forest)');
  expect(layers.relief).toContain('hyp h4');
  expect(layers.lakes).toContain('lake salt');
  expect(layers.rivers).toMatch(/class="river".*Z"/);
  expect(layers.icons).toContain('x="893" y="436"');
  expect(layers.landmarks).toContain('A &amp; B — &lt;deep&gt;');
  expect(layers.landmarks).toContain('#d-craterLake');
});
test('dry basins have no lake ink and river mouths stop at the same shared edge', () => {
  const lake = { ...world.lakes[0]!, dry: true };
  const river = world.rivers[0]!, mouth = world.to[river.mouth]!;
  const layers = render({ ...world, lakes: [lake], rivers: [{ ...river, cells: [...river.cells, mouth], mouth }] });
  expect(layers.lakes).toContain('class="saltflat"');
  expect(layers.coast.match(/class="coast"/g)).toHaveLength(1);
  expect(layers.rivers).toBe(render(world).rivers);
});

