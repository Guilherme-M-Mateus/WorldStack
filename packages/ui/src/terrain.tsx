import { useEffect, useEffectEvent, useRef, useState } from 'react';
import * as L from 'leaflet';
import type { Doc } from 'yjs';
import * as C from '@worldstack/core';
import { H, W, biomes, borders, cellsNear, findCell, outline, type Layers, type World } from '@worldstack/core/geo';
import kenney from './world-art/kenney.svg?raw';
import drawn from './world-art/drawn.svg?raw';
import worldCss from './world-art/world.css?raw';
import type { Context } from './workspace.js';

type Props = { ctx: Context; doc: Doc };
type Shown = Omit<World, 'plates' | 'icons'>;
const svgNS = 'http://www.w3.org/2000/svg';
function worker() {
  return new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
}

export function Generate({ ctx, doc }: Props) {
  const [params, set] = useState<C.TerrainParams>(() => ({
    version: 2,
    cells: 20000,
    seed: crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1,
    template: 'Continents',
    sea: 50,
    north: 60,
    south: 10,
  }));
  const [busy, wait] = useState(false);
  const task = useRef<Worker | null>(null);
  useEffect(() => () => task.current?.terminate(), []);
  const patch = (change: Partial<C.TerrainParams>) => set({ ...params, ...change });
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
            for (const key of ['checkpoint', 'climate']) map.delete(key);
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
          <button className="primary">{busy ? 'Generating…' : 'Create world'}</button>
        </fieldset>
      </form>
    </details>
  );
}

const textures = ['grass', 'forest', 'sand', 'dunes', 'rock', 'snow', 'dry', 'mud'] as const;
// Inlined: an SVG shown as an image cannot load other files.
const inline = import.meta.glob('./world-art/*.webp', { query: '?inline', import: 'default', eager: true }) as Record<string, string>;
const art = (name: string) => inline[`./world-art/${name}.webp`]!;
const symbols = (sprite: string) => sprite.replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '');
const defs =
  symbols(kenney) +
  symbols(drawn) +
  textures
    // The image overlaps its tile by half a unit: Chrome leaves hairline seams between pattern tiles otherwise.
    .map((t) => `<pattern id="tex-${t}" patternUnits="userSpaceOnUse" width="48" height="48"><image href="${art(t)}" x="-0.5" y="-0.5" width="49" height="49"/></pattern>`)
    .join('');
const order: (keyof Layers)[] = ['ocean', 'land', 'texture', 'relief', 'lakes', 'rivers', 'coast'];
/** The static map as one SVG image: still vector at any zoom, but a single element, so dragging the map
 * restyles, hit-tests and lays out nothing (as live DOM, its ~60k nodes stalled every drag). */
function worldImage(layers: Layers, natural: boolean) {
  const body =
    order.map((k) => `<g class="${k}">${layers[k]}</g>`).join('') +
    `<image class="parchment" href="${art('parchment')}" width="${W}" height="${H}" preserveAspectRatio="none"/>` +
    layers.icons +
    layers.landmarks;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="world-map${natural ? ' natural' : ''}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="none"><style>${worldCss}</style><defs>${defs}</defs>${body}</svg>`;
  return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
}
const ids = new WeakMap<object, number>();
let nextId = 0;
/** Yjs hands back the same object until a value is replaced, so identity is a cheap change key. */
const idOf = (o: object) => ids.get(o) ?? (ids.set(o, ++nextId), nextId);
const palette = ['#9b3d2e', '#2f5d8a', '#6a4c93', '#2e7d5b', '#b07a1f', '#8a2f5d', '#3d6f6f', '#7a5230'];
const colorFor = (id: string) => palette[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length]!;

type View = { map: L.Map; width: number; height: number };
type Tool = '' | C.Edit['tool'] | 'Claim' | 'Unclaim' | 'Promote';
export function TerrainLayer({
  ctx, doc, gm, base, view, blocked, onEdit,
}: Props & { gm: Doc | undefined; base: C.TerrainBase; view: View; blocked: boolean; onEdit: (v: boolean) => void }) {
  const { map } = view;
  const data = doc.getMap('map'),
    log = doc.getArray<C.Edit>('strokes');
  const value = data.get('climate'),
    climate = C.isClimate(value) ? value : C.defaultClimate;
  const [atlas, style] = useState(true),
    [revision, refresh] = useState(0),
    [status, report] = useState('Computing terrain…'),
    [info, inspect] = useState(''),
    [tool, choose] = useState<Tool>(''),
    [radius, size] = useState(12),
    [biome, select] = useState(6),
    [target, link] = useState(''),
    [active, activate] = useState(''),
    [secret, hide] = useState(false);
  const world = useRef<Shown | null>(null),
    claimCells = useRef<Set<number>[]>([]),
    [layers, setLayers] = useState<Layers | null>(null),
    [shown, setShown] = useState(0);
  const [svg] = useState(() => {
    const root = document.createElementNS(svgNS, 'svg');
    root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    root.innerHTML = `<g class="claims"></g><g class="brush"></g>`;
    return root;
  });
  const group = (name: string) => svg.querySelector('.' + name)!;
  const editable = ctx.can();
  const editing = editable && !blocked && tool !== '';
  const resolve = C.resolver(ctx.world.index);
  const byId = new Map(ctx.entries.map((e) => [e.id, e]));
  // Claims visible at the viewing date, public and (for the GM) secret.
  const claims = [...C.mapFeatures(doc, gm, ctx.view.known)].filter(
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
    log.observe(changed);
    return () => {
      log.unobserve(changed);
      overlay.remove();
    };
  }, [map, log]);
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
      setLayers(result.layers);
      world.current = result.world;
      if (hovered.current >= 0) describe(result.world, hovered.current);
      setShown((n) => n + 1);
      report('');
    };
    ctx.world
      .readAsset(base.hash)
      .then((bytes) => {
        const edits = log.toArray().filter(C.isEdit);
        if (live) job.postMessage({ params: base, bytes, edits, climate });
      })
      .catch(() => fail('Terrain asset unavailable'));
    return () => {
      live = false;
      job.terminate();
    };
  }, [base, revision, climate.temperature, climate.humidity]);
  useEffect(() => {
    if (!layers) return;
    const url = worldImage(layers, !atlas);
    const image = L.imageOverlay(url, [[0, 0], [-H, W]], { className: 'world-image' }).addTo(map).bringToBack();
    image.getElement()!.dataset.style = atlas ? 'atlas' : 'natural';
    return () => {
      image.remove();
      URL.revokeObjectURL(url);
    };
  }, [layers, atlas, map]);
  // Claims: tinted fill per claim, one ink line along every border between owners, the name at the centre.
  useEffect(() => {
    const w = world.current, layer = group('claims');
    layer.replaceChildren();
    if (!w) return;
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
  }, [shown, claimKey]);
  function describe(w: Shown, i: number) {
    const parts = [
      w.water[i] === 1 ? 'Sea' : w.lake[i]! >= 0 && w.water[i] === 2 ? (w.lakes[w.lake[i]!]!.salty ? 'Salt lake' : 'Lake') : biomes[w.biome[i]!]?.name ?? 'Land',
      `${Math.round(w.h[i]!)} m`,
      `${Math.round(w.temp[i]!)} °C`,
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
  const stroke = useRef<Set<number> | null>(null),
    last = useRef(0),
    hovered = useRef(-1);
  function brush(w: Shown, cells: Set<number>) {
    group('brush').innerHTML = cells.size ? `<path d="${outline(w.grid, (i) => cells.has(i), 1)}"/>` : '';
  }
  const move = useEffectEvent((e: PointerEvent) => {
    const w = world.current;
    if (!w) return;
    if (e.buttons && !editing) return; // dragging the map: hover updates would only cost frames
    const ll = map.mouseEventToLatLng(e), x = ll.lng, y = -ll.lat;
    if (x < 0 || x >= W || y < 0 || y >= H) return (hovered.current = -1), inspect('');
    const i = (hovered.current = last.current = findCell(w.grid, x, y, last.current));
    describe(w, i);
    // Edits made while recomputing are fine: the grid does not change, and each edit queues a new pass.
    if (!editing || !ctx.can()) return;
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || !e.isPrimary) return;
      if (tool === 'Promote') return promote(w, i);
      if ((tool === 'Claim' || tool === 'Unclaim') && !claims.some(([k]) => k === active)) return inspect('Choose or create a claim first');
      map.getContainer().setPointerCapture(e.pointerId);
      stroke.current = new Set();
    }
    if (!stroke.current || !e.isPrimary) return;
    // Claims cover land. Biome paint needs no filter (overrides only apply on land), and filtering by a
    // world that a pending edit is about to change would drop cells.
    const landOnly = tool === 'Claim';
    for (const c of cellsNear(w.grid, x, y, radius, i)) if (!landOnly || w.water[c] === 0) stroke.current.add(c);
    brush(w, stroke.current);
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
  const end = useEffectEvent(() => {
    const cells = stroke.current, w = world.current;
    stroke.current = null;
    if (w) brush(w, new Set());
    if (!cells?.size || !editing || !ctx.can()) return;
    if (tool === 'Claim' || tool === 'Unclaim') {
      const home = gm?.getMap('map').has(active) ? gm.getMap('map') : data;
      const claim = home.get(active);
      if (!C.isMapClaim(claim)) return;
      const next = new Set(claim.cells);
      for (const c of cells) tool === 'Claim' ? next.add(c) : next.delete(c);
      const updated = { ...claim, cells: [...next].sort((a, b) => a - b) };
      if (C.isMapClaim(updated)) home.set(active, updated);
      return;
    }
    const list = [...cells];
    const ops: C.Edit[] = [];
    for (let k = 0; k < list.length; k += 4096) {
      const op: C.Edit = { tool: tool as C.Edit['tool'], cells: list.slice(k, k + 4096) };
      if (tool === 'Biome') op.biome = biome;
      ops.push(op);
    }
    if (ops.every(C.isEdit) && log.length + ops.length <= C.editLimit) log.push(ops);
    else ctx.run(async () => { throw Error('Terrain edit limit reached'); });
  });
  useEffect(() => {
    const node = map.getContainer();
    const leave = () => ((hovered.current = -1), inspect(''));
    node.addEventListener('pointerleave', leave);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerdown', move);
    node.addEventListener('lostpointercapture', end);
    if (editing) {
      map.dragging.disable();
      node.classList.add('placing');
    }
    return () => {
      node.removeEventListener('pointerleave', leave);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerdown', move);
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
    if (!ctx.now || !C.isMapClaim(claim)) return;
    home.set(key, { ...claim, to: ctx.now });
  }
  const others = ctx.entries.filter((a) => a.id !== C.entityMeta(doc).id);
  return (
    <>
      <output className="floating terrain-info" aria-busy={!!status}>
        {status || info || 'Hover to inspect terrain'}
        {status && status !== 'Computing terrain…' && <button onClick={() => refresh(revision + 1)}>Retry</button>}
      </output>
      <details className="floating atlas-layers terrain-tools" onToggle={(e) => { if (!e.currentTarget.open) choose(''); }}>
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
            <label>
              Tool
              <select aria-label="Tool" disabled={blocked} value={tool} onChange={(e) => choose(e.target.value as Tool)}>
                <option value="">Explore</option>
                {[...C.edits, 'Claim', 'Unclaim', 'Promote'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            {tool && tool !== 'Promote' && (
              <label>
                Radius · {radius}
                <input type="range" min="2" max="64" value={radius} onChange={(e) => size(+e.target.value)} />
              </label>
            )}
            {tool === 'Biome' && (
              <label>
                Biome
                <select aria-label="Biome" value={biome} onChange={(e) => select(+e.target.value)}>
                  {biomes.map((b, i) => (
                    <option key={i} value={i}>{b.name}</option>
                  ))}
                </select>
              </label>
            )}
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
                  <div className="row" key={key}>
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
