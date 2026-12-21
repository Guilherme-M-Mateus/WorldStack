import { biomeIds } from './biomes.js';
import { landmarkKinds, rng, type Landmark, type LandmarkKind, type World } from './types.js';

const SYL = ['ka', 'ru', 'vel', 'dor', 'is', 'hel', 'mor', 'tha', 'yn', 'qua', 'sil', 'bar', 'en', 'or', 'lu', 'vath', 'ash', 'mi', 'tor', 'zen'];
const num = (v: number) => Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const MAX_PER_KIND: Partial<Record<LandmarkKind, number>> = { 'Geyser field': 2, Volcano: 4 };

const wrap: Record<LandmarkKind, (n: string) => string> = {
  Volcano: (n) => `Mount ${n}`, 'Crater lake': (n) => `Lake ${n}`, Waterfall: (n) => `${n} Falls`,
  Canyon: (n) => `the ${n} Canyon`, 'Geyser field': (n) => `the ${n} Geysers`, 'Hot spring': (n) => `${n} Springs`,
  Sinkhole: (n) => `the ${n} Sinkhole`, 'Giant tree': (n) => `the Elder of ${n}`, 'Natural arch': (n) => `the ${n} Arch`,
  Fjord: (n) => `${n} Fjord`, 'Salt flat': (n) => `the ${n} Salt Flat`, Oasis: (n) => `${n} Oasis`, Atoll: (n) => `${n} Atoll`,
};

function candidates(w: World) {
  const g = w.grid, out = Object.fromEntries(landmarkKinds.map((k) => [k, [] as number[]])) as Record<LandmarkKind, number[]>;
  const rq: number[] = [];
  for (let i = 0; i < g.n; i++) if (w.river[i]! >= 0) rq.push(w.q[i]!);
  rq.sort((a, b) => a - b);
  const qBig = rq.length ? rq[Math.floor(rq.length * 0.7)]! : Infinity;
  const nb = (i: number, f: (j: number) => boolean) => {
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if (f(g.adj[k]!)) return true;
    return false;
  };
  for (let i = 0; i < g.n; i++) {
    const b = w.biome[i]!;
    if (b === 255) continue;
    const T = w.temp[i]!, P = w.prec[i]!, h = w.h[i]!, lat = Math.abs(w.lat[i]!), volc = w.plates.volcanic[i]!;
    const desert = b === biomeIds.hot || b === biomeIds.cold || b === biomeIds.dunes;
    if (volc === 2) {
      out.Volcano.push(i);
      if (P > 600 && h > 1000) out['Crater lake'].push(i);
    }
    if (volc > 0 && P > 300) out['Geyser field'].push(i);
    if (P > 300 && (volc > 0 || (w.plates.boundary[i]! > 0 && w.relief[i]! >= 1))) out['Hot spring'].push(i);
    const to = w.to[i]!;
    if (w.river[i]! >= 0 && to >= 0) {
      const drop = h - w.h[to]!, km = Math.hypot(g.x[to]! - g.x[i]!, g.y[to]! - g.y[i]!) * w.kmPerUnit;
      if (w.q[i]! >= 2 && drop > 50 && drop / km >= 5) out.Waterfall.push(i);
      if (w.q[i]! >= qBig && h > 800 && P < 600) out.Canyon.push(i);
    }
    if (w.coast[i]! <= 6 && h < 300 && w.relief[i] === 0 && P > 500 && b !== biomeIds.wetland && b !== biomeIds.bog) out.Sinkhole.push(i);
    if (b === biomeIds.rain && P > 2000 || b === biomeIds.savanna || (lat >= 37 && lat <= 42 && w.coast[i]! <= 3 && T >= 10 && T <= 16 && P >= 1000 && P <= 3000 && h < 900))
      out['Giant tree'].push(i);
    if ((desert || b === biomeIds.steppe) && P >= 200 && P <= 400 && w.relief[i]! >= 1 || b === biomeIds.rocky) out['Natural arch'].push(i);
    if (w.coast[i] === 1 && lat > (P > 1500 ? 45 : 50) && nb(i, (j) => w.water[j] === 1) &&
      (h > 1000 || nb(i, (j) => w.h[j]! > 1000 || nb(j, (m) => w.h[m]! > 1000)))) out.Fjord.push(i);
    if (b === biomeIds.salt) out['Salt flat'].push(i);
    if (P < 150 && (w.river[i]! >= 0 || nb(i, (j) => w.water[j] === 2 || w.river[j]! >= 0))) out.Oasis.push(i);
    if (lat < 28 && T >= 22 && h < 50 && !nb(i, (j) => w.water[j] === 0)) out.Atoll.push(i);
  }
  return { out, qBig };
}

function text(w: World, kind: LandmarkKind, i: number) {
  const h = w.h[i]!, P = w.prec[i]!, T = w.temp[i]!, to = w.to[i]!, g = w.grid;
  switch (kind) {
    case 'Volcano': return `A ${num(h)} m ${h > 2500 ? 'stratovolcano' : 'shield volcano'} on an active volcanic belt; fertile ash slopes.`;
    case 'Crater lake': return `A caldera lake at ${num(h)} m, fed by about ${num(P)} mm of rain a year.`;
    case 'Waterfall': {
      const drop = h - w.h[to]!, km = Math.hypot(g.x[to]! - g.x[i]!, g.y[to]! - g.y[i]!) * w.kmPerUnit;
      return `The river drops ${num(drop)} m within ${num(km)} km, carrying about ${num(w.q[i]!)} m3/s.`;
    }
    case 'Canyon': return `A river cut through a ${num(h)} m plateau that gets only ${num(P)} mm of rain.`;
    case 'Geyser field': return `Ground water meets volcanic heat near ${num(h)} m; steam and mineral terraces.`;
    case 'Hot spring': return `Heated springs along a tectonic belt at ${num(h)} m, with ${num(P)} mm of rain feeding them.`;
    case 'Sinkhole': return `Collapsed limestone on a low plain at ${num(h)} m, with ${num(P)} mm of rain a year.`;
    case 'Giant tree': return `A colossal tree in a ${T > 20 ? 'hot' : 'misty'} land with ${num(P)} mm of rain a year.`;
    case 'Natural arch': return `Wind-carved rock in country with ${num(P)} mm of rain a year.`;
    case 'Fjord': return `A glacier-cut inlet below ${num(Math.max(h, 1000))} m peaks at ${Math.round(Math.abs(w.lat[i]!))} degrees latitude.`;
    case 'Salt flat': return `A dry lake bed crusted with salt, at ${num(h)} m.`;
    case 'Oasis': return `Water in a land that gets only ${num(P)} mm of rain a year.`;
    case 'Atoll': return `A low coral ring on a sunken volcano, ${T.toFixed(0)} C on average.`;
  }
}

/** abundance scales the landmark count (1 normal). */
export function landmarks(w: World, seed: number, abundance = 1): void {
  const g = w.grid, rand = rng(seed ^ 0x1a4d), { out } = candidates(w);
  let landCells = 0;
  for (let i = 0; i < g.n; i++) if (w.biome[i] !== 255) landCells++;
  const cap = Math.round(Math.max(3, landCells / 2500) * abundance), minD2 = (8 * g.spacing) ** 2;
  const shuffle = <T>(a: T[]) => {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
    return a;
  };
  const kinds = shuffle(landmarkKinds.filter((k) => out[k].length)), pools = new Map(kinds.map((k) => [k, shuffle(out[k])]));
  const taken = new Map<LandmarkKind, number>(), res: Landmark[] = [];
  for (let progress = true; progress && res.length < cap; ) {
    progress = false;
    for (const kind of kinds) {
      const pool = pools.get(kind)!;
      if (res.length >= cap || (taken.get(kind) ?? 0) >= (MAX_PER_KIND[kind] ?? 3)) continue;
      while (pool.length) {
        const c = pool.pop()!;
        if (res.some((m) => (g.x[m.cell]! - g.x[c]!) ** 2 + (g.y[m.cell]! - g.y[c]!) ** 2 < minD2)) continue;
        const name = Array.from({ length: 2 + Math.floor(rand() * 2) }, () => SYL[Math.floor(rand() * SYL.length)]!).join('');
        res.push({ cell: c, kind, name: wrap[kind](name[0]!.toUpperCase() + name.slice(1)), text: text(w, kind, c) });
        taken.set(kind, (taken.get(kind) ?? 0) + 1);
        progress = true;
        break;
      }
    }
  }
  w.landmarks = res;
}
