// Frozen generator v1. Changes to the numerical pipeline belong in a new version.
import { biomes, type Biome, type Climate, type Stroke, type TerrainParams } from './terrain.js';
export type Field = { height: Uint16Array; paint: Uint8Array };
export const sea = 32768;
const clamp = (x: number, max = 65535) => Math.min(max, Math.max(0, Math.round(x)));
function random(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function noise(seed: number) {
  const rand = random(seed),
    grid = Float64Array.from({ length: 65536 }, () => rand() * 2 - 1);
  function fade(t: number) {
    return t * t * (3 - 2 * t);
  }
  return (x: number, y: number) => {
    const a = Math.floor(x),
      b = Math.floor(y),
      i = a + b * 257,
      u = fade(x - a),
      v = fade(y - b);
    return (
      (grid[i & 65535]! * (1 - u) + grid[(i + 1) & 65535]! * u) * (1 - v) +
      (grid[(i + 257) & 65535]! * (1 - u) + grid[(i + 258) & 65535]! * u) * v
    );
  };
}
export function generate(p: TerrainParams, sketch?: Uint8Array): Field {
  const w = p.width,
    h = w / 2,
    n = w * h,
    height = new Uint16Array(n),
    rand = random(p.seed),
    sample = noise(p.seed);
  const faults = Array.from({ length: 7 }, () => ({ x: rand(), y: rand(), slope: rand() * 3 - 1.5 }));
  for (let i = 0; i < n; i++) {
    const x = (i % w) / w,
      y = Math.floor(i / w) / h;
    let f = 0,
      amp = 0.36;
    for (let k = 4; k <= 512; k *= 2) {
      f += amp * sample(x * k, (y * k) / 2);
      amp *= 0.36 + p.roughness * 0.0035;
    }
    const dx = x - 0.5,
      dy = y - 0.5;
    let land: number;
    switch (p.template) {
      case 'Continent':
        land = 0.32 - 1.85 * (dx * dx + dy * dy);
        break;
      case 'Supercontinent':
        land = 0.42 - 1.65 * (dx * dx * dx * dx * 4 + dy * dy * dy * dy * 4);
        break;
      case 'Archipelago':
        land = sample(x * 14, y * 7) * 0.32 - 0.09;
        break;
      case 'Island chain':
        land = 0.16 - 1.7 * Math.abs(dy - 0.45 * dx + 0.15 * sample(x * 5, 1)) + 0.22 * sample(x * 16, y * 8);
        break;
      case 'Sketch':
        land = sketch?.[Math.floor(y * 128) * 256 + Math.floor(x * 256)] ? 0.26 : -0.26;
        break;
    }
    let ridge = 0;
    for (const a of faults) {
      const d = Math.abs(y - a.y - (x - a.x) * a.slope + 0.12 * f);
      ridge = Math.max(ridge, 1 - d * 15 - Math.abs(x - a.x) * 3);
    }
    const edge = Math.min(1, Math.min(x, y, 1 - x, 1 - y) * 18);
    const z = land + f * (p.template === 'Archipelago' ? 0.55 : 0.85) + 0.5 - p.sea / 100;
    height[i] = clamp(
      sea +
        37500 *
          (edge *
            (z + ridge * ridge * (1 - Math.abs(sample(x * 80, y * 40))) * Math.min(1, Math.max(0, z * 10))) -
            0.65 * (1 - edge)),
    );
  }
  if (p.erosion) {
    for (let j = 0; j < n / 5; j++) {
      let i = Math.floor(rand() * n),
        sediment = 0;
      for (let step = 0; step < 40 && height[i]! > sea; step++) {
        let next = i;
        for (const k of [i - 1, i + 1, i - w, i + w]) if (height[k]! < height[next]!) next = k;
        const delta = Math.round(((height[i]! - height[next]!) * 0.45 - sediment) * 0.3);
        height[i] = clamp(height[i]! - delta);
        sediment += delta;
        if (next === i) break;
        i = next;
      }
      height[i] = clamp(height[i]! + sediment);
    }
  }
  return { height, paint: new Uint8Array(n) };
}

export function dab(field: Field, w: number, s: Stroke, i: number, level: number) {
  const { height: a, paint } = field,
    r = s.radius,
    cx = i % w,
    cy = Math.floor(i / w);
  for (let y = Math.max(1, cy - r); y <= Math.min(w / 2 - 2, cy + r); y++)
    for (let x = Math.max(1, cx - r); x <= Math.min(w - 2, cx + r); x++) {
      const j = y * w + x,
        t = 1 - ((x - cx) ** 2 + (y - cy) ** 2) / (r * r);
      if (t <= 0) continue;
      const z = a[j]!;
      switch (s.tool) {
        case 'Biome':
          paint[j] = s.biome + 1;
          break;
        case 'Clear biome':
          paint[j] = 0;
          break;
        case 'Raise':
          a[j] = clamp(z + 1600 * t);
          break;
        case 'Lower':
          a[j] = clamp(z - 1600 * t);
          break;
        case 'Flatten':
          a[j] = clamp(z + (level - z) * t);
          break;
        case 'Smooth':
          a[j] = clamp(z + ((a[j - 1]! + a[j + 1]! + a[j - w]! + a[j + w]!) / 4 - z) * t);
          break;
        case 'Roughen':
          a[j] = clamp(z + (((Math.imul(j ^ i, 2654435761) >>> 16) - 32768) / 20) * t);
          break;
      }
    }
}
export function replay(field: Field, w: number, strokes: Stroke[]) {
  for (const s of strokes) {
    const level = field.height[s.points[0]!]!;
    if (level === undefined) continue;
    for (const i of s.points) if (i < field.height.length) dab(field, w, s, i, level);
  }
  return field;
}

export function classify(table: Biome[], temp: number, rain: number, z: number, wet: boolean) {
  if (temp < -12) return 0;
  if (z > 3100) return 1;
  if (z < 45) return 2;
  if (wet && rain > 800) return 3;
  for (let j = 4; j < table.length; j++) if (temp >= table[j]!.minTemp && rain >= table[j]!.minRain) return j;
  return table.length - 1;
}
export function weather(a: Uint16Array, p: TerrainParams, c: Climate) {
  const w = p.width,
    h = w / 2,
    temp = new Int16Array(a.length),
    rain = new Uint16Array(a.length);
  for (let y = 0; y < h; y++) {
    const lat = Math.abs(p.north + ((p.south - p.north) * y) / (h - 1));
    const east = c.wind === 'Eastward' || (c.wind === 'Latitude bands' && lat >= 30 && lat < 60);
    let water = 1,
      last = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + (east ? x : w - 1 - x),
        z = Math.max(0, (a[i]! - sea) / 5);
      temp[i] = Math.round(30 - lat * 0.57 - z * 0.0065 + c.temperature);
      if (!z) water = 1;
      const lift = Math.max(0, z - last);
      const loss = Math.min(0.8, (3 + w * 0.00045) / w + lift * 0.00042);
      rain[i] = clamp((1 + c.humidity / 100) * water * (1400 + lift * 9) * (1 - lat / 160), 10000);
      water = water * (1 - loss) + 0.00045;
      last = z;
    }
  }
  return { temp, rain };
}

// Priority flood with integer buckets. Each receiver is earlier in flood order,
// providing a strictly downhill tie-break across flats and filled basins.
export function drain(a: Uint16Array, w: number, rain: Uint16Array) {
  const n = a.length,
    head = new Int32Array(65536).fill(-1),
    next = new Int32Array(n),
    order = new Int32Array(n);
  const to = new Int32Array(n).fill(-2),
    surface = new Float64Array(n),
    flow = new Float64Array(n),
    lake = new Uint8Array(n);
  let count = 0;
  function enqueue(i: number, z: number, parent: number) {
    surface[i] = z;
    to[i] = parent;
    next[i] = head[z]!;
    head[z] = i;
  }
  for (let i = 0; i < n; i++) {
    flow[i] = rain[i]!;
    if (a[i]! <= sea || i < w || i >= n - w || i % w === 0 || i % w === w - 1) enqueue(i, sea, -1);
  }
  for (let z = sea; z < 65536; z++)
    while (head[z] !== -1) {
      const i = head[z]!;
      head[z] = next[i]!;
      order[count++] = i;
      for (const k of [i - w, i - 1, i + 1, i + w]) {
        if (to[k] === -2) enqueue(k, Math.max(z, a[k]!), i);
      }
    }
  const threshold = 70000 * (w / 512);
  for (let j = n - 1; j >= 0; j--) {
    const i = order[j]!,
      k = to[i]!;
    if (k >= 0) flow[k] = flow[k]! + flow[i]!;
  }
  // Fill the whole connected basin once its spillway has sufficient inflow.
  for (let j = 0; j < n; j++) {
    const i = order[j]!,
      k = to[i]!;
    if (
      surface[i]! > a[i]! &&
      k >= 0 &&
      (flow[i]! >= threshold / 3 || (lake[k] && surface[k] === surface[i]))
    )
      lake[i] = 1;
  }
  // Grade flats by less than one height unit so every channel strictly descends.
  for (let j = 0; j < n; j++) {
    const i = order[j]!;
    if (to[i]! >= 0) surface[i] = surface[i]! + j / n;
  }
  return { surface, flow, lake, to, threshold };
}
export function derive(field: Field, p: TerrainParams, c: Climate, table: Biome[] = biomes) {
  const a = field.height,
    w = p.width,
    { temp, rain } = weather(a, p, c),
    water = drain(a, w, rain);
  const zones = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    if (a[i]! <= sea) {
      zones[i] = 255;
      continue;
    }
    if (water.lake[i]) {
      zones[i] = 254;
      continue;
    }
    const wet = water.flow[i]! > water.threshold / 4 && Math.abs(a[i]! - a[i - w]!) < 90;
    zones[i] = field.paint[i]
      ? field.paint[i]! - 1
      : classify(table, temp[i]!, rain[i]!, (a[i]! - sea) / 5, wet);
  }
  return { ...field, ...water, temp, rain, zones };
}
export type Terrain = ReturnType<typeof derive>;

export async function pack(field: Field) {
  const bytes = new Uint8Array(field.height.length * 3),
    view = new DataView(bytes.buffer);
  field.height.forEach((v, i) => view.setUint16(i * 2, v, true));
  bytes.set(field.paint, field.height.length * 2);
  return new Uint8Array(
    await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
  );
}
export async function unpack(bytes: Uint8Array, w: number): Promise<Field> {
  const n = (w * w) / 2,
    raw = new Uint8Array(n * 3);
  const reader = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .getReader();
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (length + value.length > raw.length) {
      await reader.cancel();
      throw Error('Oversized terrain asset');
    }
    raw.set(value, length);
    length += value.length;
  }
  if (length !== raw.length) throw Error('Incomplete terrain asset');
  const view = new DataView(raw.buffer),
    height = new Uint16Array(n),
    paint = raw.slice(2 * n);
  for (let i = 0; i < n; i++) {
    height[i] = view.getUint16(i * 2, true);
    if (paint[i]! > biomes.length) throw Error('Invalid terrain paint');
  }
  return { height, paint };
}

export function river(t: Terrain, i: number) {
  return t.zones[i]! < 254 && t.flow[i]! >= t.threshold;
}
export function render(t: Terrain, w: number, table: Biome[], atlas: boolean) {
  const pixels = new Uint8ClampedArray(t.height.length * 4);
  const colors = table.map((b) => [1, 3, 5].map((i) => parseInt(b.color.slice(i, i + 2), 16)));
  const seaColor = atlas ? [140, 174, 175] : [46, 99, 122],
    ink = atlas ? [56, 82, 88] : [64, 131, 164];
  function water(i: number, depth: number, coast: boolean) {
    for (let k = 0; k < 3; k++) pixels[i * 4 + k] = coast && atlas ? ink[k]! : seaColor[k]! + depth;
    pixels[i * 4 + 3] = 255;
  }
  const a = t.height;
  for (let i = 0; i < a.length; i++) {
    const b = t.zones[i]!,
      z = a[i]!;
    if (b >= 254) {
      const coast = [i - 1, i + 1, i - w, i + w].some((j) => t.zones[j]! < 254);
      water(i, b === 254 ? 18 : Math.max(-46, 24 + (z - sea) / 360), coast);
      continue;
    }
    const shade = hillshade(a, w, i);
    const color = colors[b]!;
    for (let k = 0; k < 3; k++) {
      let v = color[k]! * 4;
      for (const j of [i - 1, i + 1, i - w, i + w]) v += (colors[t.zones[j]!] ?? color)[k]!;
      pixels[i * 4 + k] = (atlas ? v * 0.078 + [92, 82, 61][k]! : v / 8) + shade;
    }
    pixels[i * 4 + 3] = 255;
  }
  for (let i = 0; i < a.length; i++)
    if (river(t, i)) {
      const r = Math.min(4, Math.floor(Math.sqrt(t.flow[i]! / t.threshold) / 4));
      for (let y = -r; y <= r; y++)
        for (let x = -r; x <= r; x++)
          if (x * x + y * y <= r * r) {
            const j = i + y * w + x;
            if (j >= 0 && j < a.length && t.zones[j]! < 254) pixels.set(ink, j * 4);
          }
    }
  return pixels;
}
export function hillshade(a: Uint16Array, w: number, i: number) {
  return Math.max(-65, Math.min(65, (a[i + 1]! - a[i - 1]! + (a[i + w]! - a[i - w]!)) * 0.022));
}

// Follow the river downstream, or walk clockwise around the lake's exterior.
export function trace(t: Terrain, w: number, i: number) {
  const points: [number, number][] = [];
  const point = (x: number, y: number) => points.push([x / w, (y * 2) / w]);
  if (river(t, i)) {
    while (i >= 0) {
      point((i % w) + 0.5, Math.floor(i / w) + 0.5);
      if (!river(t, i)) break;
      i = t.to[i]!;
    }
  } else if (t.lake[i]) {
    while (t.lake[i - w]) i -= w;
    let x = i % w,
      y = Math.floor(i / w),
      d = 0;
    const startX = x,
      startY = y;
    do {
      point(x, y);
      x += [1, 0, -1, 0][d]!;
      y += [0, 1, 0, -1][d]!;
      const j = y * w + x;
      const right = [j, j - 1, j - w - 1, j - w];
      if (t.lake[right[(d + 3) % 4]!]) d = (d + 3) % 4;
      else if (!t.lake[right[d]!]) d = (d + 1) % 4;
    } while ((x !== startX || y !== startY) && points.length <= t.height.length * 4);
  }
  if (points.length <= 4096) return points;
  return Array.from({ length: 4096 }, (_, k) => points[Math.round((k * (points.length - 1)) / 4095)]!);
}
