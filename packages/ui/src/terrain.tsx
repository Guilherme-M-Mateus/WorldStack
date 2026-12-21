import { useEffect, useEffectEvent, useRef, useState } from 'react';
import * as L from 'leaflet';
import type { Doc, YMapEvent } from 'yjs';
import * as C from '@worldstack/core';
import { H, W, biomeTable, borders, cellsInPolygon, cellsNear, findCell, linePath, outline, patch, type Layers, type World } from '@worldstack/core/geo';
import { WorldRules } from './terrain-plane.js';
import kenney from './world-art/kenney.svg?raw';
import drawn from './world-art/drawn.svg?raw';
import worldCss from './world-art/world.css?raw';
import { editable as isEditable, openMenu } from './menu.js';
import type { Context } from './workspace.js';

type Props = { ctx: Context; doc: Doc };
type Shown = Omit<World, 'plates' | 'icons'>;
const svgNS = 'http://www.w3.org/2000/svg';
function worker() {
  return new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
}

export function Generate({ ctx, doc }: Props) {
  const [preset, pick] = useState(C.planePresets[0]!);
  const [shape, adjust] = useState(C.defaultShape);
  const [settings, set] = useState<C.TerrainParams>(() => ({
    version: 2,
    cells: 20000,
    seed: crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1,
    template: 'Continents',
    sea: 50,
    north: 60,
    south: 10,
  }));
  const custom = (['peaks', 'rough', 'erosion'] as const).some((k) => shape[k] !== C.defaultShape[k]);
  const params = custom ? { ...settings, shape } : settings;
  const [busy, wait] = useState(false);
  const task = useRef<Worker | null>(null);
  useEffect(() => () => task.current?.terminate(), []);
  const patch = (change: Partial<C.TerrainParams>) => set({ ...settings, ...change });
  const legacy = C.isLegacyTerrain(doc.getMap('map').get('base'));
  function start() {
    if (!ctx.can() || busy) return;
    const job = (task.current = worker());
    wait(true);
    function fail(message: string) {
      job.terminate();
      wait(false);
      ctx.run(async () => {
        throw Error(message);
      });
    }
    job.onerror = (e) => fail(e.message);
    job.onmessage = ({ data }) => {
      job.terminate();
      if (data.error) return fail(data.error);
      ctx.run(async () => {
        try {
          if (!ctx.can() || task.current !== job) return;
          const hash = await ctx.world.putAsset(data.asset, 'gz');
          const map = doc.getMap('map');
          const old = map.get('base');
          if (!ctx.can() || task.current !== job || (old !== undefined && !C.isLegacyTerrain(old))) return;
          doc.transact(() => {
            // Terrain v1 data is replaced, not migrated.
            map.delete('checkpoint');
            map.set('climate', preset.climate);
            if (preset.plane === C.defaultPlane) map.delete('plane');
            else map.set('plane', preset.plane);
            const log = doc.getArray('strokes');
            if (log.length) log.delete(0, log.length);
            map.set('base', { ...params, kind: 'terrain', hash });
          });
        } finally {
          wait(false);
        }
      });
    };
    job.postMessage({ params });
  }
  return (
    <details className="terrain-create" open={legacy || undefined}>
      <summary>Generate world</summary>
      {legacy && <p>This map was made with the old terrain generator, which was removed. Generate a new world to replace it.</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Template
            <select aria-label="Template" value={params.template} onChange={(e) => patch({ template: e.target.value as C.Template })}>
              {C.templates.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Detail
            <select aria-label="Detail" value={params.cells} onChange={(e) => patch({ cells: +e.target.value as C.TerrainParams['cells'] })}>
              {C.cellCounts.map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString()} cells
                </option>
              ))}
            </select>
          </label>
          {(
            [
              ['seed', 'Seed', 0, 2147483647],
              ['sea', 'Sea level', 1, 99],
              ['north', 'North latitude', params.south + 10, 90],
              ['south', 'South latitude', -90, params.north - 10],
            ] as const
          ).map(([k, name, min, max]) => (
            <label key={k}>
              {name}
              <input required type="number" min={min} max={max} value={params[k]} onChange={(e) => patch({ [k]: +e.target.value })} />
            </label>
          ))}
          <details>
            <summary>Advanced</summary>
            <label>Plane
              <select aria-label="Plane" value={preset.plane.name} onChange={(e) => {
                const next = C.planePresets.find((p) => p.plane.name === e.target.value)!;
                pick(next);
                patch({ template: next.template ?? params.template, sea: next.sea ?? params.sea });
                if (next.shape) adjust(next.shape);
              }}>
                {C.planePresets.map(({ plane }) => <option key={plane.name}>{plane.name}</option>)}
              </select>
            </label>
            {([['peaks', 'Mountain height', 25, 300], ['rough', 'Ruggedness', 0, 100], ['erosion', 'Erosion', 0, 300]] as const)
              .map(([k, name, min, max]) => <label key={k}>
                {name} · {shape[k]}{k !== 'rough' && '%'}
                <input aria-label={name} type="range" min={min} max={max} value={shape[k]} onChange={(e) => adjust({ ...shape, [k]: +e.target.value })} />
              </label>)}
          </details>
          <button className="primary">{busy ? 'Generating…' : 'Create world'}</button>
        </fieldset>
      </form>
    </details>
  );
}

// Inlined: an SVG shown as an image cannot load other files.
const inline = import.meta.glob('./world-art/*.webp', { query: '?inline', import: 'default', eager: true }) as Record<string, string>;
const art = (name: string) => inline[`./world-art/${name}.webp`]!;
const symbols = (sprite: string) => sprite.replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '');
const defs =
  symbols(kenney) +
  symbols(drawn) +
  C.textures
    // The image overlaps its tile by half a unit: Chrome leaves hairline seams between pattern tiles otherwise.
    .map((t) => `<pattern id="tex-${t}" patternUnits="userSpaceOnUse" width="48" height="48"><image href="${art(t)}" x="-0.5" y="-0.5" width="49" height="49"/></pattern>`)
    .join('');
const order: (keyof Layers)[] = ['ocean', 'land', 'texture', 'relief', 'lakes', 'rivers', 'coast'];
/** The static map as one SVG image: still vector at any zoom, but a single element, so dragging the map
 * restyles, hit-tests and lays out nothing (as live DOM, its ~60k nodes stalled every drag). */
function worldImage(layers: Layers, natural: boolean, plane: C.Plane) {
  const colors = natural && JSON.stringify(plane) === JSON.stringify(C.defaultPlane) ? '' :
    `--sea:${plane.seaColor};--lake:${plane.lakeColor};--river:${plane.riverColor}`;
  const body =
    order.map((k) => `<g class="${k}">${layers[k]}</g>`).join('') +
    `<image class="parchment" href="${art('parchment')}" width="${W}" height="${H}" preserveAspectRatio="none"/>` +
    layers.icons +
    layers.landmarks;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="${colors}" class="world-map${natural ? ' natural' : ''}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="none"><style>${worldCss}</style><defs>${defs}</defs>${body}</svg>`;
  return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
}
/** The terrain as a bitmap in the atlas style, for the assistant to look at. */
export async function terrainBitmap(t: { base: C.TerrainBase; edits: C.Edit[]; climate: C.Climate; plane?: C.Plane }, bytes: Uint8Array) {
  const plane = C.isPlane(t.plane) ? t.plane : C.defaultPlane;
  const layers = await new Promise<Layers>((resolve, reject) => {
    const job = worker();
    job.onmessage = ({ data }) => (job.terminate(), data.error ? reject(Error(data.error)) : resolve(data.layers));
    job.onerror = (e) => (job.terminate(), reject(Error(e.message || 'Terrain unavailable')));
    job.postMessage({ params: t.base, bytes, edits: t.edits, climate: t.climate, plane });
  });
  const url = worldImage(layers, false, plane);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return await createImageBitmap(img, { resizeWidth: W, resizeHeight: H });
  } finally {
    URL.revokeObjectURL(url);
  }
}
const ids = new WeakMap<object, number>();
let nextId = 0;
/** Yjs hands back the same object until a value is replaced, so identity is a cheap change key. */
const idOf = (o: object) => ids.get(o) ?? (ids.set(o, ++nextId), nextId);
const palette = ['#9b3d2e', '#2f5d8a', '#6a4c93', '#2e7d5b', '#b07a1f', '#8a2f5d', '#3d6f6f', '#7a5230'];
const colorFor = (id: string) => palette[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length]!;

// Generated landmarks have a kind instead of an explicit sprite. Preserve their rendered icon on edit.
const landmarkIcons: Record<Exclude<World['landmarks'][number]['kind'], 'Landmark'>, (typeof C.sprites)[number]> = {
  Volcano: 'k-volcano', 'Crater lake': 'd-craterLake', Waterfall: 'd-waterfall',
  Canyon: 'd-canyon', 'Geyser field': 'd-geyser', 'Hot spring': 'd-hotSpring',
  Sinkhole: 'd-sinkhole', 'Giant tree': 'd-giantTree', 'Natural arch': 'd-arch',
  Fjord: 'k-peaks', 'Salt flat': 'd-saltFlat', Oasis: 'd-oasis', Atoll: 'k-waves',
};

type View = { map: L.Map; width: number; height: number };
type Tool = '' | C.Edit['tool'] | 'Claim' | 'Unclaim' | 'Promote';
export function TerrainLayer({
  ctx, doc, gm, base, view, showClaims, blocked, onEdit, siteReader, setReady,
}: Props & { setReady:(v:boolean)=>void; siteReader: { current: ((x:number,y:number) => C.Site) | null }; gm: Doc | undefined; base: C.TerrainBase; view: View; showClaims: boolean; blocked: boolean; onEdit: (v: boolean) => void }) {
  const { map } = view;
  const data = doc.getMap('map'),
    log = doc.getArray<C.Edit>('strokes');
  const value = data.get('climate'),
    climate = C.isClimate(value) ? value : C.defaultClimate;
  const stored = data.get('plane'), plane = C.isPlane(stored) ? stored : C.defaultPlane;
  const [atlas, style] = useState(true),
    [revision, refresh] = useState(0),
    [status, report] = useState('Computing terrain…'),
    [info, inspect] = useState(''),
    [simple, simplify] = useState(false),
    [tool, setTool] = useState<Tool>(''),
    [method, setMethod] = useState('Brush'),
    [region, setRegion] = useState(''),
    [amounts, setAmounts] = useState({ Height: '500', Temperature: '5', Rainfall: '25' }),
    [mark, setMark] = useState<{ cell: number; existing: boolean; moving: boolean; landmark: NonNullable<C.Edit['landmark']> }>(),
    [radius, size] = useState(12),
    [chosen, select] = useState(6),
    [target, link] = useState(''),
    [active, activate] = useState(''),
    [secret, hide] = useState(false);
  const world = useRef<Shown | null>(null),
    claimCells = useRef<Set<number>[]>([]),
    [imageData, setImageData] = useState<{ layers: Layers; plane: C.Plane; table: World['table'] }>(),
    [shown, setShown] = useState(0);
  const [svg] = useState(() => {
    const root = document.createElementNS(svgNS, 'svg');
    root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    root.innerHTML = `<g class="claims"></g><g class="brush"></g>`;
    return root;
  });
  const group = (name: string) => svg.querySelector('.' + name)!;
  function choose(next: Tool) {
    setTool(next);
    setMark(undefined);
    if (!next) simplify(false);
  }
  const table = imageData?.plane === plane ? imageData.table : biomeTable(plane);
  const biome = table[chosen] ? chosen : 6;
  const area = tool && tool !== 'River' && tool !== 'Landmark' && tool !== 'Promote';
  const numeric = tool === 'Height' || tool === 'Temperature' || tool === 'Rainfall' ? tool : undefined;
  const editable = ctx.can();
  const editing = editable && !blocked && tool !== '';
  const resolve = C.resolver(ctx.world.index);
  const byId = new Map(ctx.entries.map((e) => [e.id, e]));
  // Claims visible at the viewing date, public and (for the GM) secret.
  const features = C.mapFeatures(doc, gm, ctx.view.known);
  const polygon = features.get(region);
  const claims = [...features].filter(
    (pair): pair is [string, C.MapClaim] =>
      pair[1].type === 'Claim' && byId.has(pair[1].entityId) && (!ctx.now || C.inRange(pair[1], ctx.now.day, resolve)),
  );
  const claimKey = claims.map(([k, c]) => k + idOf(c)).join();
  useEffect(() => {
    onEdit(editing);
    return () => onEdit(false);
  }, [editing]);
  useEffect(() => {
    svg.classList.toggle('natural', !atlas);
  }, [atlas]);
  useEffect(() => {
    svg.classList.add('world-map');
    const overlay = L.svgOverlay(svg, [[0, 0], [-H, W]]).addTo(map);
    const changed = () => refresh((n) => n + 1);
    const rules = (e: YMapEvent<unknown>) => {
      if (e.keysChanged.has('plane') || e.keysChanged.has('climate')) changed();
    };
    data.observe(rules);
    log.observe(changed);
    return () => {
      data.unobserve(rules);
      log.unobserve(changed);
      overlay.remove();
    };
  }, [map, log, data]);
  useEffect(() => {
    let live = true;
    const job = worker();
    report('Computing terrain…');
    const fail = (message: string) => {
      job.terminate();
      if (live) report(message);
    };
    job.onerror = (e) => fail(e.message || 'Terrain unavailable');
    job.onmessage = ({ data: result }) => {
      job.terminate();
      if (!live) return;
      if (result.error) return fail(result.error);
      setImageData({ layers: result.layers, plane, table: result.world.table });
      world.current = result.world;
      siteReader.current = (x,y) => C.siteAt(result.world,x,y);
      setReady(true);
      if (hovered.current >= 0) describe(result.world, hovered.current);
      setShown((n) => n + 1);
      report('');
    };
    ctx.world
      .readAsset(base.hash)
      .then((bytes) => {
        const edits = log.toArray().filter(C.isEdit);
        if (live) job.postMessage({ params: base, bytes, edits, climate, plane });
      })
      .catch(() => fail('Terrain asset unavailable'));
    return () => {
      live = false;
      setReady(false);
      siteReader.current = null;
      job.terminate();
    };
  }, [base, revision, climate.temperature, climate.humidity, plane]);
  useEffect(() => {
    if (!imageData) return;
    const url = worldImage(imageData.layers, !atlas, imageData.plane);
    const image = L.imageOverlay(url, [[0, 0], [-H, W]], { className: 'world-image' }).addTo(map).bringToBack();
    image.getElement()!.dataset.style = atlas ? 'atlas' : 'natural';
    return () => {
      image.remove();
      URL.revokeObjectURL(url);
    };
  }, [imageData, atlas, map]);
  // Claims: tinted fill per claim, one ink line along every border between owners, the name at the centre.
  useEffect(() => {
    const w = world.current, layer = group('claims');
    layer.replaceChildren();
    if (!w || !showClaims) { claimCells.current = []; return; }
    const owner = new Int32Array(w.grid.n).fill(-1);
    claimCells.current = claims.map(([, c]) => new Set(c.cells.filter((i) => i < w.grid.n)));
    claims.forEach(([, c], k) => {
      const cells = claimCells.current[k]!;
      if (!cells.size) return;
      for (const i of cells) owner[i] = k;
      const fill = document.createElementNS(svgNS, 'path');
      fill.setAttribute('d', outline(w.grid, (i) => cells.has(i)));
      fill.setAttribute('fill', c.color);
      fill.setAttribute('class', 'claim');
      const label = document.createElementNS(svgNS, 'text');
      let x = 0, y = 0;
      for (const i of cells) (x += w.grid.x[i]!), (y += w.grid.y[i]!);
      label.setAttribute('x', String(x / cells.size));
      label.setAttribute('y', String(y / cells.size));
      label.setAttribute('class', 'claim-name');
      label.style.fontSize = Math.min(64, Math.max(10, Math.sqrt(cells.size) * w.grid.spacing * 0.22)) + 'px';
      label.setAttribute('fill', c.color);
      label.textContent = byId.get(c.entityId)?.name ?? '';
      layer.append(fill, label);
    });
    const line = document.createElementNS(svgNS, 'path');
    line.setAttribute('d', borders(w.grid, (i) => owner[i]!));
    line.setAttribute('class', 'claim-border');
    layer.prepend(line);
  }, [shown, claimKey, showClaims]);
  function describe(w: Shown, i: number) {
    const t = w.temp[i]!, amp = w.amp[i]!;
    const parts = [
      w.water[i] === 1 ? w.plane.sea : w.lake[i]! >= 0 && w.water[i] === 2 ? (w.lakes[w.lake[i]!]!.salty ? 'Salt ' : '') + w.plane.lake : w.table[w.biome[i]!]?.name ?? 'Land',
      `${Math.round(w.h[i]!)} m`,
      `${Math.round(t)} °C (${Math.round(t - amp)}…${Math.round(t + amp)})`,
      `${Math.round(w.prec[i]!)} mm/yr`,
    ];
    if (w.water[i] === 0)
      parts.push(`Fertility ${w.fertility[i]} · Fauna ${w.fauna[i]} · Humidity ${w.humidity[i]} · Rain ${w.rainfall[i]}`);
    if (w.river[i]! >= 0) parts.push('River');
    const mark = w.landmarks.find((m) => m.cell === i);
    if (mark) parts.push(`${mark.name}: ${mark.text}`);
    const owners = claims.filter((_, k) => claimCells.current[k]?.has(i)).map(([, c]) => byId.get(c.entityId)?.name);
    if (owners.length) parts.push('Claimed by ' + owners.join(', '));
    inspect(parts.join(' · '));
  }
  function push(...edits: C.Edit[]) {
    if (!editing || !ctx.can()) return false;
    const ops: C.Edit[] = [];
    for (const edit of edits) {
      const { cells, tool } = edit;
      for (let k = 0; k < cells.length; k += tool === 'River' ? 4095 : 4096) {
        ops.push({ ...edit, cells: cells.slice(k, k + 4096) });
        if (k + 4096 >= cells.length) break;
      }
    }
    const valid = ops.every(C.isEdit);
    if (!valid || log.length + ops.length > C.editLimit) {
      ctx.run(async () => { throw Error(valid ? 'Terrain edit limit reached' : 'Invalid terrain edit'); });
      return false;
    }
    if (ops.length) log.push(ops);
    return true;
  }
  function apply(cells: number[]) {
    if (!editing || !ctx.can() || !cells.length || !tool || tool === 'Promote') return;
    if (tool === 'Claim' || tool === 'Unclaim') {
      const home = gm?.getMap('map').has(active) ? gm.getMap('map') : data;
      const claim = home.get(active);
      if (!C.isMapClaim(claim) || !claims.some(([k]) => k === active)) return inspect('Choose or create a claim first');
      const next = new Set(claim.cells);
      for (const c of cells) {
        if (tool === 'Unclaim') next.delete(c);
        else if (world.current?.water[c] === 0) next.add(c);
      }
      const updated = { ...claim, cells: [...next].sort((a, b) => a - b) };
      if (C.isMapClaim(updated)) home.set(active, updated);
      return;
    }
    const edit: C.Edit = { tool, cells };
    if (tool === 'Biome') edit.biome = biome;
    if (numeric) edit.value = amounts[numeric] === '' ? NaN : +amounts[numeric];
    push(edit);
  }
  const stroke = useRef<{ cells: Set<number>; points: [number, number][]; path: number[] } | null>(null),
    last = useRef(0),
    hovered = useRef(-1);
  function brush(w: Shown, cells: Set<number>) {
    group('brush').innerHTML = cells.size ? `<path d="${outline(w.grid, (i) => cells.has(i), 1)}"/>` : '';
  }
  function regionCells() {
    const w = world.current;
    return w && polygon?.type === 'Polygon' ? cellsInPolygon(w.grid, polygon.coordinates.map(([x, y]) => [x * W, y * H])) : [];
  }
  useEffect(() => {
    const w = world.current;
    if (editing && area && method === 'Region' && w) brush(w, new Set(regionCells()));
    if (method === 'Region' && area) return () => group('brush').replaceChildren();
  }, [editing, tool, method, polygon, shown]);
  useEffect(() => {
    return () => {
      group('brush').replaceChildren();
      stroke.current = null;
    };
  }, [editing, tool, method]);
  const move = useEffectEvent((e: PointerEvent) => {
    const w = world.current;
    if (!w || !e.isPrimary || (e.buttons && !editing)) return;
    const ll = map.mouseEventToLatLng(e), x = ll.lng, y = -ll.lat;
    if (x < 0 || x >= W || y < 0 || y >= H) return (hovered.current = -1), inspect('');
    const i = (hovered.current = last.current = findCell(w.grid, x, y, last.current));
    describe(w, i);
    if (!editing || !ctx.can() || (area && method === 'Region')) return;
    if (e.type === 'pointerdown') {
      if (e.button !== 0) return;
      if (tool === 'Promote') return promote(w, i);
      if (tool === 'Landmark') {
        if (mark?.moving) {
          if (push({ tool: 'Remove landmark', cells: [mark.cell] }, { tool, cells: [i], landmark: mark.landmark })) setMark(undefined);
        } else {
          const m = w.landmarks.find((m) => m.cell === i);
          const icon = m?.icon ?? (m && m.kind !== 'Landmark' ? landmarkIcons[m.kind] : 'k-tower');
          setMark({ cell: i, existing: !!m, moving: false, landmark: { name: m?.name ?? '', text: m?.text ?? '', icon } });
        }
        return;
      }
      map.getContainer().setPointerCapture(e.pointerId);
      stroke.current = { cells: new Set(), points: [], path: [] };
      if (area && method === 'Fill') stroke.current.cells = new Set(patch(w, i));
    }
    if (!stroke.current) return;
    const { cells, points, path } = stroke.current;
    if (tool === 'River') {
      const from = path.at(-1);
      if (from === i) return;
      for (const c of from === undefined ? [i] : linePath(w.grid, from, i).slice(1)) {
        path.push(c);
        cells.add(c);
      }
    } else if (method === 'Lasso') {
      const prev = points.at(-1);
      if (prev && Math.hypot(x - prev[0], y - prev[1]) < 1) return;
      points.push([x, y]);
      group('brush').innerHTML = `<path d="M${points.join('L')}Z"/>`;
      return;
    } else if (method === 'Brush') {
      for (const c of cellsNear(w.grid, x, y, radius, i)) if (tool !== 'Claim' || w.water[c] === 0) cells.add(c);
    } else if (e.type !== 'pointerdown') return;
    brush(w, cells);
  });
  function promote(w: Shown, i: number) {
    if (!target || !byId.has(target)) return inspect('Choose an entity to link first');
    const at = (c: number): C.MapPoint => [w.grid.x[c]! / W, w.grid.y[c]! / H];
    const river = w.rivers[w.river[i]!];
    if (river) {
      const shape = { type: 'LineString', entityId: target, color: '#31759a', coordinates: river.cells.slice(0, 4096).map(at) };
      if (C.isMapShape(shape)) data.set('shape:' + C.newId(), shape);
    } else if (w.lake[i]! >= 0 || w.landmarks.some((m) => m.cell === i)) {
      const pin: C.MapPin = { type: 'Point', entityId: target, coordinates: at(i) };
      if (C.isMapPin(pin)) data.set('pin:' + C.newId(), pin);
    } else return inspect('Click a river, lake or landmark');
    choose('');
  }
  const end = useEffectEvent((e: PointerEvent) => {
    const current = stroke.current, w = world.current;
    if (!current || !w || !e.isPrimary) return;
    if (e.type === 'pointerup' && (tool === 'River' || method === 'Lasso')) move(e);
    stroke.current = null;
    group('brush').replaceChildren();
    if (e.type === 'pointercancel') return;
    const { path, points, cells } = current;
    if (tool === 'River') {
      if (path.length > 1) apply(path);
    } else apply(method === 'Lasso' ? cellsInPolygon(w.grid, points) : [...cells]);
  });
  useEffect(() => {
    const node = map.getContainer();
    const leave = () => ((hovered.current = -1), inspect(''));
    node.addEventListener('pointerleave', leave);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerdown', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    node.addEventListener('lostpointercapture', end);
    if (editing) {
      map.dragging.disable();
      node.classList.add('placing');
    }
    return () => {
      node.removeEventListener('pointerleave', leave);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerdown', move);
      node.removeEventListener('pointerup', end);
      node.removeEventListener('pointercancel', end);
      node.removeEventListener('lostpointercapture', end);
      if (editing) {
        map.dragging.enable();
        node.classList.remove('placing');
        stroke.current = null;
      }
    };
  }, [map, editing]);
  function change(patch: Partial<C.Climate>) {
    const next = { ...climate, ...patch };
    if (ctx.can() && C.isClimate(next)) data.set('climate', next);
  }
  function newClaim() {
    if (!ctx.can() || !byId.has(target)) return;
    const claim: C.MapClaim = { type: 'Claim', entityId: target, cells: [], color: colorFor(target) };
    if (ctx.now) claim.from = ctx.now;
    const key = 'claim:' + C.newId();
    (secret && gm ? gm : doc).getMap('map').set(key, claim);
    activate(key);
    choose('Claim');
  }
  function endClaim(key: string) {
    const home = gm?.getMap('map').has(key) ? gm.getMap('map') : data;
    const claim = home.get(key);
    if (!ctx.can() || !ctx.now || !C.isMapClaim(claim)) return;
    home.set(key, { ...claim, to: ctx.now });
  }
  const others = ctx.entries.filter((a) => a.id !== C.entityMeta(doc).id);
  return (
    <>
      <output
        className="floating terrain-info"
        aria-busy={!!status}
        onContextMenu={(e) => openMenu(e, [!!info && { label: 'Copy description', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(info) }], 'Terrain')}
      >
        {status || info || 'Hover to inspect terrain'}
        {status && status !== 'Computing terrain…' && <button onClick={() => refresh(revision + 1)}>Retry</button>}
      </output>
      <details
        className="floating atlas-layers terrain-tools"
        onContextMenu={(e) => {
          if (isEditable(e.target)) return;
          openMenu(e, [
            { label: atlas ? 'Natural style' : 'Atlas style', icon: 'map', onSelect: () => style(!atlas) },
            !!tool && { label: 'Back to Explore', icon: 'close', onSelect: () => choose('') },
          ], 'World');
        }}
        onToggle={(e) => { if (!e.currentTarget.open) choose(''); }}>
        <summary>World · {atlas ? 'Atlas' : 'Natural'}</summary>
        <small>{base.template} · seed {base.seed} · {base.cells.toLocaleString()} cells</small>
        <label>
          Style
          <select aria-label="Style" value={atlas ? 'Atlas' : 'Natural'} onChange={(e) => style(e.target.value === 'Atlas')}>
            <option>Atlas</option>
            <option>Natural</option>
          </select>
        </label>
        {editable && (
          <>
            <label>Mode
              <select aria-label="Mode" disabled={blocked} value={simple ? 'Change biome' : 'Detailed'} onChange={(e) => {
                const paint = e.target.value === 'Change biome';
                simplify(paint);
                choose(paint ? 'Biome' : '');
              }}>
                <option>Change biome</option><option>Detailed</option>
              </select>
            </label>
            {!simple && <label>Tool
              <select aria-label="Tool" disabled={blocked} value={tool} onChange={(e) => choose(e.target.value as Tool)}>
                <option value="">Explore</option>
                {[...C.edits, 'Claim', 'Unclaim', 'Promote'].map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>}
            {(simple || tool === 'Biome') && <label>Biome
              <select aria-label="Biome" value={tool === 'Clear biome' ? -1 : biome} onChange={(e) => {
                const id = +e.target.value;
                if (id >= 0) select(id);
                choose(id < 0 ? 'Clear biome' : 'Biome');
              }}>
                {simple && <option value="-1">Natural</option>}
                {table.map((b, i) => <option key={i} value={i}>{b.name}</option>)}
              </select>
            </label>}
            {numeric && <label>{numeric} {numeric === 'Height' ? '(m)' : numeric === 'Temperature' ? '(Δ °C)' : '(% change)'}
              <input aria-label={numeric} required type="number" min={numeric === 'Height' ? -11000 : numeric === 'Temperature' ? -60 : -100}
                max={numeric === 'Height' ? 9000 : numeric === 'Temperature' ? 60 : 900} value={amounts[numeric]}
                onChange={(e) => setAmounts({ ...amounts, [numeric]: e.target.value })} />
            </label>}
            {area && <label>Select
              <select aria-label="Select" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option>Brush</option><option>Fill</option><option>Lasso</option><option>Region</option>
              </select>
            </label>}
            {area && method === 'Brush' && <label>Radius · {radius}
              <input type="range" min="2" max="64" value={radius} onChange={(e) => size(+e.target.value)} />
            </label>}
            {area && method === 'Region' && <>
              <label>Region
                <select aria-label="Region" value={region} onChange={(e) => setRegion(e.target.value)}>
                  <option value="">Choose region</option>
                  {[...features].map(([key, f]) => f.type === 'Polygon' &&
                    <option key={key} value={key}>{byId.get(f.entityId)?.name ?? 'Unnamed region'}</option>)}
                </select>
              </label>
              <button disabled={!editing || !shown || polygon?.type !== 'Polygon'} onClick={() => apply(regionCells())}>Apply</button>
            </>}
            {tool === 'River' && <p>Drag from the source to the mouth.</p>}
            {tool === 'Landmark' && (!mark ? <p>Click a cell to place or edit a landmark.</p> :
              <form onSubmit={(e) => {
                e.preventDefault();
                if (!mark.moving && push({ tool, cells: [mark.cell], landmark: mark.landmark })) setMark(undefined);
              }}>
                {mark.moving ? <p>Click the new location for {mark.landmark.name}.</p> : <>
                  <label>Name<input required maxLength={80} value={mark.landmark.name} onChange={(e) => setMark({ ...mark, landmark: { ...mark.landmark, name: e.target.value } })} /></label>
                  <label>Text<textarea maxLength={400} value={mark.landmark.text} onChange={(e) => setMark({ ...mark, landmark: { ...mark.landmark, text: e.target.value } })} /></label>
                  <label>Icon<select aria-label="Icon" value={mark.landmark.icon} onChange={(e) => setMark({ ...mark, landmark: { ...mark.landmark, icon: e.target.value } })}>
                    {C.sprites.map((icon) => <option key={icon}>{icon}</option>)}
                  </select></label>
                  <button disabled={!editing}>Save</button>
                  {mark.existing && <>
                    <button type="button" disabled={!mark.landmark.name} onClick={() => setMark({ ...mark, moving: true })}>Move</button>
                    <button type="button" onClick={() => { if (push({ tool: 'Remove landmark', cells: [mark.cell] })) setMark(undefined); }}>Delete</button>
                  </>}
                </>}
                <button type="button" onClick={() => setMark(undefined)}>Cancel</button>
              </form>)}
            {(tool === 'Promote' || tool === 'Claim' || tool === 'Unclaim') && (
              <label>
                Entity
                <select aria-label="Entity" value={target} onChange={(e) => link(e.target.value)}>
                  <option value="">Choose entity</option>
                  {others.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </label>
            )}
            {tool === 'Promote' && <p>Click a river to add a path, or a lake or landmark to add a pin, linked to the entity.</p>}
            {(tool === 'Claim' || tool === 'Unclaim') && (
              <fieldset className="claims">
                <legend>Claims{ctx.now ? ' at the viewing date' : ''}</legend>
                {claims.map(([key, c]) => (
                  <div
                    className="row"
                    key={key}
                    onContextMenu={(e) => {
                      if (isEditable(e.target)) return;
                      openMenu(e, [
                        active !== key && { label: 'Paint this claim', icon: 'edit', onSelect: () => activate(key) },
                        { label: 'Open ' + (byId.get(c.entityId)?.name ?? 'entity'), icon: 'book-open', onSelect: () => ctx.visit(c.entityId) },
                        !!ctx.now && { label: 'End here', icon: 'calendar', onSelect: () => endClaim(key) },
                      ], byId.get(c.entityId)?.name);
                    }}
                  >
                    <label>
                      <input type="radio" name="claim" checked={active === key} onChange={() => activate(key)} />
                      <span className="swatch" style={{ background: c.color }} /> {byId.get(c.entityId)?.name}
                    </label>
                    {ctx.now && <button onClick={() => endClaim(key)} title="The claim ends at the viewing date">End here</button>}
                  </div>
                ))}
                {gm && (
                  <label>
                    <input type="checkbox" checked={secret} onChange={(e) => hide(e.target.checked)} /> Secret claim
                  </label>
                )}
                <button disabled={!byId.has(target)} onClick={newClaim}>
                  New claim{ctx.now ? ' from the viewing date' : ''}
                </button>
              </fieldset>
            )}
            <WorldRules ctx={ctx} doc={doc} plane={plane} />
            <label>
              Temperature {climate.temperature} °C
              <input type="range" min="-40" max="40" value={climate.temperature} onChange={(e) => change({ temperature: +e.target.value })} />
            </label>
            <label>
              Humidity {climate.humidity}%
              <input type="range" min="-100" max="100" value={climate.humidity} onChange={(e) => change({ humidity: +e.target.value })} />
            </label>
          </>
        )}
      </details>
    </>
  );
}
