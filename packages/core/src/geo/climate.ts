// Temperature, seasonality and precipitation for terrain v2 (nature.md §2, FMG-style advection).
import { H, type Climate, type Grid } from './types.js';

const rad = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
/** 0 below a, 1 above b, linear between. */
const ramp = (v: number, a: number, b: number) => clamp((v - a) / (b - a), 0, 1);
/** Supply of rain by |latitude|, mm/yr (C8). Above Earth's ocean+land zonal mean in the storm tracks, which land on windward coasts. */
const ZONAL: [number, number][] = [[0, 2400], [10, 1800], [20, 800], [28, 450], [38, 800], [50, 1150], [60, 850], [70, 400], [90, 120]];
function zonal(a: number) {
  for (let k = 1; k < ZONAL.length; k++) {
    const [a1, p1] = ZONAL[k]!;
    if (a <= a1) {
      const [a0, p0] = ZONAL[k - 1]!;
      return p0 + ((p1 - p0) * (a - a0)) / (a1 - a0);
    }
  }
  return ZONAL[ZONAL.length - 1]![1];
}

/** Ocean = below-sea cells connected to the canvas edge (g.border). coast: land 1,2,3… from ocean; ocean -1,-2,…; capped at ±127. water: 1 ocean, else 0. */
export function oceanMask(g: Grid, h: Float32Array) {
  const n = g.n, water = new Uint8Array(n), coast = new Int8Array(n), queue = new Int32Array(n);
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) if (g.border[i] && h[i]! <= 0) { water[i] = 1; queue[qt++] = i; }
  while (qh < qt) {
    const i = queue[qh++]!;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (!water[j] && h[j]! <= 0) { water[j] = 1; queue[qt++] = j; }
    }
  }
  // distance to the other class, measured within each class
  const dist = new Int16Array(n);
  qh = qt = 0;
  for (let i = 0; i < n; i++)
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++)
      if (water[g.adj[k]!] !== water[i]) { dist[i] = 1; queue[qt++] = i; break; }
  while (qh < qt) {
    const i = queue[qh++]!;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (!dist[j] && water[j] === water[i]) { dist[j] = dist[i]! + 1; queue[qt++] = j; }
    }
  }
  for (let i = 0; i < n; i++) coast[i] = (water[i] ? -1 : 1) * (dist[i] ? Math.min(dist[i]!, 127) : 127);
  return { water, coast };
}

/** Latitude per cell: linear from north (y=0) to south (y=H). */
export function latitudes(g: Grid, north: number, south: number) {
  const lat = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) lat[i] = north + ((south - north) * g.y[i]!) / H;
  return lat;
}

/** km per world unit: (north - south) * 111.2 / H. */
export const kmPerUnit = (north: number, south: number) => ((north - south) * 111.2) / H;

/** dT adds °C and dP multiplies precipitation per cell (local edits); seasons scales the seasonal swing. */
export function climate(
  g: Grid, h: Float32Array, water: Uint8Array, coast: Int8Array, lat: Float32Array, km: number, c: Climate,
  dT?: Float32Array, dP?: Float32Array, seasons = 1,
) {
  const n = g.n, hop = g.spacing * km;
  const temp = new Float32Array(n), amp = new Float32Array(n), prec = new Float32Array(n);
  const dkm = (i: number) => (coast[i]! > 0 ? coast[i]! * hop : 0);

  // Which side the sea is on: -1 west, +1 east, 0 either; spread inland from the coast ring.
  const side = new Int8Array(n), seen = new Uint8Array(n), queue = new Int32Array(n);
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) {
    if (coast[i] !== 1) continue;
    let sx = 0;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if (water[g.adj[k]!] === 1) sx += g.x[g.adj[k]!]! - g.x[i]!;
    side[i] = sx < -0.3 * g.spacing ? -1 : sx > 0.3 * g.spacing ? 1 : 0;
    seen[i] = 1;
    queue[qt++] = i;
  }
  while (qh < qt) {
    const i = queue[qh++]!;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (!seen[j] && coast[j]! > 0) { seen[j] = 1; side[j] = side[i]!; queue[qt++] = j; }
    }
  }
  // Cold current on west coasts at 10-30°, warm current on east coasts at 25-45° (C5).
  const cold = new Float32Array(n), warm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (coast[i]! <= 0) continue;
    const a = Math.abs(lat[i]!);
    if (side[i] === -1) cold[i] = ramp(a, 8, 12) * (1 - ramp(a, 28, 32)) * Math.exp(-dkm(i) / 400);
    else if (side[i] === 1) warm[i] = ramp(a, 22, 27) * (1 - ramp(a, 43, 47)) * Math.exp(-dkm(i) / 500);
  }

  for (let i = 0; i < n; i++) {
    const a = Math.abs(lat[i]!), base = -20 + 47 * Math.cos(a * rad) ** 1.3, sea = Math.max(0.85 * base + 3, -1.8);
    if (water[i] === 1) {
      temp[i] = sea + c.temperature;
      amp[i] = (0.05 * a) / 3;
      continue;
    }
    const d = dkm(i), sl = base + (sea - base) * Math.exp(-d / 500);
    temp[i] = sl - 6.5 * (Math.max(h[i]!, 0) / 1000) + 3 * warm[i]! - 4 * cold[i]! + c.temperature;
    amp[i] = (0.05 + 0.45 * (1 - Math.exp(-d / 1500))) * a;
  }

  // Wind per cell (C6): zonal u (+east), meridional v in screen y (down = south); mirrored in the south.
  const wx = new Float32Array(n), wy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(lat[i]!), sg = lat[i]! >= 0 ? 1 : -1;
    const westerly = ramp(a, 26, 34) - ramp(a, 56, 64);
    const u = -1 + 2 * westerly, v = 0.5 * (1 - 2 * westerly) * sg, len = Math.hypot(u, v);
    if (len < 0.2) { wx[i] = 1; wy[i] = 0; } else { wx[i] = u / len; wy[i] = v / len; }
  }
  // alignment of the j→i step with i's wind; > MIN means j is upwind of i
  const MIN = 0.25;
  const align = (i: number, j: number) => {
    const dx = g.x[i]! - g.x[j]!, dy = g.y[i]! - g.y[j]!;
    return (dx * wx[i]! + dy * wy[i]!) / Math.hypot(dx, dy);
  };
  // Process cells upwind-first (Kahn order on the upwind graph; any cycle is broken at the next unprocessed cell).
  const indeg = new Int32Array(n), done = new Uint8Array(n), moist = new Float32Array(n), rain = new Float32Array(n);
  for (let i = 0; i < n; i++)
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if (align(i, g.adj[k]!) > MIN) indeg[i]!++;
  qh = qt = 0;
  for (let i = 0; i < n; i++) if (!indeg[i]) queue[qt++] = i;
  for (let scan = 0, left = n; left > 0; ) {
    if (qh === qt) {
      while (done[scan]) scan++;
      queue[qt++] = scan;
    }
    const i = queue[qh++]!;
    left--;
    done[i] = 1;
    let sw = 0, sm = 0, sh = 0;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!, a = align(i, j);
      if (a > MIN && done[j]) { sw += a; sm += a * moist[j]!; sh += a * Math.max(h[j]!, 0); }
    }
    const S = zonal(Math.abs(lat[i]!));
    if (water[i] === 1) {
      moist[i] = sw ? sm / sw + (S - sm / sw) * 0.7 : S;
      rain[i] = S;
    } else {
      let m = sw ? sm / sw : 0.4 * S;
      m *= Math.exp(-hop / 4000); // C13, with forest recycling (Amazon-like decay)
      if (m < 0.6 * S) m += 0.08 * (0.6 * S - m); // recycling: slow, so rain shadows persist (C12)
      const dh = Math.max(0, Math.max(h[i]!, 0) - (sw ? sh / sw : 0)) / 1000;
      // C11/C12: rain grows with slope (per km, so it does not depend on cell size); the air mass loses 1 - e^-0.5 per km climbed
      // C12: hills barely dry the air; real ranges (above ~800 m) cast rain shadows.
      const f = (1 - Math.exp(-0.5 * dh)) * ramp(h[i]!, 500, 1500);
      let p = m * (1 + Math.min(8, (250 * dh) / hop)) * Math.exp(-Math.max(0, h[i]! - 2500) / 2500);
      if (Math.abs(lat[i]!) > 70) p = Math.min(p, 250); // C17
      rain[i] = p * (1 - 0.9 * cold[i]!) * (1 + 0.4 * warm[i]!); // C14
      moist[i] = m * (1 - f);
    }
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (!done[j] && align(j, i) > MIN && --indeg[j]! === 0) queue[qt++] = j;
    }
  }
  const hum = Math.max(0, 1 + c.humidity / 100);
  for (let i = 0; i < n; i++) {
    prec[i] = clamp(rain[i]! * hum * (dP ? dP[i]! : 1), 0, 12000);
    // Clear skies and dry ground: subtropical deserts run ~5 °C above the zonal mean (Sahara, Arabia),
    // less on cold-current coasts (Atacama, Namib).
    if (water[i] !== 1) temp[i]! += 5 * (1 - ramp(prec[i]!, 200, 700)) * (1 - ramp(Math.abs(lat[i]!), 35, 48)) * (1 - cold[i]!);
    if (dT) temp[i]! += dT[i]!;
    amp[i]! *= seasons;
  }
  return { temp, amp, prec };
}
