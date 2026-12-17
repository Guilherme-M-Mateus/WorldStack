import { useEffect, useRef, useState, useEffectEvent } from 'react';
import * as L from 'leaflet';
import type { Doc } from 'yjs';
import * as C from '@worldstack/core';
import { dab, hillshade, river, sea, trace, type Terrain } from '@worldstack/core/terrain-v1';
import type { Context } from './workspace.js';

type Props = { ctx: Context; doc: Doc };
function worker() {
  return new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
}

export function Generate({ ctx, doc }: Props) {
  const [params, set] = useState<C.TerrainParams>(() => ({
    version: 1,
    width: 1024,
    seed: crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1,
    template: 'Continent',
    sea: 50,
    roughness: 50,
    erosion: false,
    north: 75,
    south: -65,
  }));
  const [busy, wait] = useState(false),
    [erase, toggle] = useState(false);
  const sketch = useRef<HTMLCanvasElement>(null),
    task = useRef<Worker | null>(null);
  useEffect(
    () => () => {
      task.current?.terminate();
      task.current = null;
    },
    [],
  );
  const patch = (change: Partial<C.TerrainParams>) => set({ ...params, ...change });
  function paint(e: React.PointerEvent<HTMLCanvasElement>) {
    const c = e.currentTarget,
      box = c.getBoundingClientRect(),
      g = c.getContext('2d')!;
    c.setPointerCapture(e.pointerId);
    g.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    g.fillStyle = '#b8bb7e';
    g.beginPath();
    g.arc(
      ((e.clientX - box.left) * 256) / box.width,
      ((e.clientY - box.top) * 128) / box.height,
      8,
      0,
      Math.PI * 2,
    );
    g.fill();
  }
  function start() {
    if (!ctx.can() || busy) return;
    const pixels = sketch.current?.getContext('2d')!.getImageData(0, 0, 256, 128).data;
    const mask =
      pixels && Uint8Array.from({ length: 256 * 128 }, (_, i) => (pixels[i * 4 + 3]! > 127 ? 1 : 0));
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
          if (ctx.can() && task.current === job && !map.has('base'))
            map.set('base', { ...params, kind: 'terrain', hash });
        } finally {
          wait(false);
        }
      });
    };
    job.postMessage({ params, sketch: mask });
  }
  return (
    <details className="terrain-create">
      <summary>Generate terrain</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Template
            <select
              aria-label="Template"
              value={params.template}
              onChange={(e) => patch({ template: e.target.value as C.TerrainParams['template'] })}
            >
              {C.templates.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          {params.template === 'Sketch' && (
            <>
              <label>
                Paint land · erase for sea{' '}
                <input
                  type="checkbox"
                  aria-label="Erase land"
                  checked={erase}
                  onChange={(e) => toggle(e.target.checked)}
                />
              </label>
              <canvas
                width="256"
                height="128"
                aria-label="Sketch land"
                ref={sketch}
                onPointerDown={paint}
                onPointerMove={(e) => {
                  if (e.buttons) paint(e);
                }}
              />
            </>
          )}
          <label>
            Size
            <select
              aria-label="Size"
              value={params.width}
              onChange={(e) => patch({ width: +e.target.value })}
            >
              {[512, 1024, 2048].map((w) => (
                <option key={w} value={w}>
                  {w} × {w / 2}
                </option>
              ))}
            </select>
          </label>
          {(
            [
              ['seed', 'Seed', 0, 2147483647],
              ['roughness', 'Roughness', 0, 100],
              ['sea', 'Sea level', 1, 99],
              ['north', 'North latitude', params.south, 90],
              ['south', 'South latitude', -90, params.north],
            ] as const
          ).map(([k, name, min, max]) => (
            <label key={k}>
              {name}
              <input
                required
                type="number"
                min={min}
                max={max}
                value={params[k]}
                onChange={(e) => patch({ [k]: +e.target.value })}
              />
            </label>
          ))}
          <label>
            Hydraulic erosion
            <input
              type="checkbox"
              checked={params.erosion}
              onChange={(e) => patch({ erosion: e.target.checked })}
            />
          </label>
          <button className="primary">{busy ? 'Generating…' : 'Create terrain'}</button>
        </fieldset>
      </form>
    </details>
  );
}

function Biomes({ ctx, table }: { ctx: Context; table: C.Biome[] }) {
  const [draft, set] = useState(table);
  return (
    <details>
      <summary>World biomes</summary>
      <p>First matching minimum °C and mm/year wins after special terrain. The last row is the fallback.</p>
      {draft.map((b, i) => {
        const edit = (change: Partial<C.Biome>) =>
          set(draft.map((item, k) => (k === i ? { ...item, ...change } : item)));
        return (
          <div className="row" key={i}>
            <input
              aria-label={'Biome name ' + (i + 1)}
              value={b.name}
              maxLength={40}
              onChange={(e) => edit({ name: e.target.value })}
            />
            <input
              type="color"
              aria-label={'Color for ' + b.name}
              value={b.color}
              onChange={(e) => edit({ color: e.target.value })}
            />
            {i >= 4 && i < draft.length - 1 && (
              <>
                <input
                  type="number"
                  aria-label={'Minimum temperature for ' + b.name}
                  value={b.minTemp}
                  onChange={(e) => edit({ minTemp: +e.target.value })}
                />
                <input
                  type="number"
                  aria-label={'Minimum rain for ' + b.name}
                  value={b.minRain}
                  onChange={(e) => edit({ minRain: +e.target.value })}
                />
              </>
            )}
          </div>
        );
      })}
      <button
        disabled={!C.isBiomes(draft)}
        onClick={() => {
          if (ctx.can() && C.isBiomes(draft)) ctx.world.index.getMap('meta').set('biomes', draft);
        }}
      >
        Apply to world
      </button>
    </details>
  );
}

type View = { map: L.Map; width: number; height: number };
export function TerrainLayer({
  ctx,
  doc,
  base,
  view,
  blocked,
  onEdit,
}: Props & { base: C.TerrainBase; view: View; blocked: boolean; onEdit: (v: boolean) => void }) {
  const { map, width: w, height: h } = view;
  const data = doc.getMap('map'),
    log = doc.getArray<C.Stroke>('strokes');
  const raw = ctx.world.index.getMap('meta').get('biomes'),
    table = C.isBiomes(raw) ? raw : C.biomes;
  const checkpoint = data.get('checkpoint');
  const value = data.get('climate'),
    climate = C.isClimate(value) ? value : C.defaultClimate;
  const [atlas, style] = useState(true),
    [revision, refresh] = useState(0);
  const [status, report] = useState('Computing terrain…'),
    [info, inspect] = useState('');
  const [tool, choose] = useState<C.Stroke['tool'] | 'Promote' | ''>(''),
    [radius, size] = useState(15),
    [biome, select] = useState(4),
    [target, link] = useState('');
  const [canvas] = useState(() => document.createElement('canvas'));
  const hovered = useRef(-1);
  function describe(t: Terrain, i: number) {
    const zone = t.zones[i]!,
      name = river(t, i) ? 'River' : zone === 255 ? 'Sea' : zone === 254 ? 'Lake' : table[zone]!.name;
    inspect(`${name} · ${Math.round((t.height[i]! - sea) / 5)} m · ${t.temp[i]} °C · ${t.rain[i]} mm/yr`);
  }
  const terrain = useRef<Terrain | null>(null);
  // Reuse the immutable asset across brush strokes and climate changes.
  const source = useRef<{ hash: string; bytes: Uint8Array } | null>(null);
  async function readHeight(hash: string) {
    if (source.current?.hash === hash) return source.current.bytes;
    const bytes = await ctx.world.readAsset(hash);
    source.current = { hash, bytes };
    return bytes;
  }
  const editable = ctx.can();
  const active = editable && !blocked && tool !== '';
  useEffect(() => {
    onEdit(active);
    return () => onEdit(false);
  }, [active]);
  useEffect(() => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const host = document.createElementNS(svg.namespaceURI, 'foreignObject');
    host.setAttribute('width', String(w));
    host.setAttribute('height', String(h));
    canvas.width = w;
    canvas.height = h;
    host.append(canvas);
    svg.append(host);
    const overlay = L.svgOverlay(svg, [
      [0, 0],
      [-h, w],
    ]).addTo(map);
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
    const strokes = log.toArray();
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
      terrain.current = result.t;
      if (hovered.current >= 0) describe(result.t, hovered.current);
      canvas.getContext('2d')!.putImageData(new ImageData(result.pixels, w, h), 0, 0);
      report('');
      if (result.asset && ctx.can())
        ctx.run(async () => {
          const hash = await ctx.world.putAsset(result.asset, 'gz');
          const digest = await C.strokeDigest(base.hash, strokes);
          if (
            !live ||
            !ctx.can() ||
            data.get('base') !== base ||
            log.length !== strokes.length ||
            !strokes.every((s, i) => log.get(i) === s)
          )
            return;
          if (ctx.sync) {
            data.set('checkpoint', { hash, count: strokes.length, digest });
            return;
          }
          doc.transact(() => {
            data.set('base', { ...base, hash });
            data.delete('checkpoint');
            log.delete(0, strokes.length);
          });
        });
    };
    async function load() {
      let bytes: Uint8Array | undefined,
        skip = 0;
      if (
        C.isCheckpoint(checkpoint) &&
        checkpoint.count <= strokes.length &&
        checkpoint.digest === (await C.strokeDigest(base.hash, strokes.slice(0, checkpoint.count)))
      ) {
        // A checkpoint is optional. Its asset may still be syncing.
        bytes = await readHeight(checkpoint.hash).catch(() => undefined);
        if (bytes) skip = checkpoint.count;
      }
      bytes ??= await readHeight(base.hash);
      const tail = strokes.slice(skip);
      if (live)
        job.postMessage({
          params: base,
          bytes,
          strokes: tail,
          climate,
          table,
          atlas,
          compact: editable && tail.length >= 32,
        });
    }
    load().catch(() => fail('Terrain asset unavailable'));
    return () => {
      live = false;
      job.terminate();
    };
  }, [base, revision, atlas, climate, table, editable, log, checkpoint]);
  function change(patch: Partial<C.Climate>) {
    const next = { ...climate, ...patch };
    if (ctx.can() && C.isClimate(next)) data.set('climate', next);
  }
  const stroke = useRef<{ op: C.Stroke; level: number } | null>(null);
  const move = useEffectEvent((e: PointerEvent) => {
    const t = terrain.current;
    if (!t) return;
    const ll = map.mouseEventToLatLng(e),
      x = Math.floor(ll.lng),
      y = Math.floor(-ll.lat),
      i = y * w + x;
    if (x < 0 || x >= w || y < 0 || y >= h) {
      hovered.current = -1;
      inspect('');
      return;
    }
    hovered.current = i;
    describe(t, i);
    if (!active || !ctx.can() || !tool || (status && tool === 'Promote')) return;
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || !e.isPrimary) return;
      if (tool === 'Promote') {
        if (!target || !ctx.entries.some((a) => a.id === target)) return;
        const shape = {
          type: river(t, i) ? 'LineString' : 'Polygon',
          entityId: target,
          color: '#31759a',
          coordinates: trace(t, w, i),
        };
        if (C.isMapShape(shape)) {
          data.set('shape:' + C.newId(), shape);
          choose('');
        } else inspect('Choose a lake or river');
        return;
      }
      map.getContainer().setPointerCapture(e.pointerId);
      stroke.current = { op: { tool, radius, biome, points: [] }, level: t.height[i]! };
    }
    const current = stroke.current;
    if (!current || !e.isPrimary) return;
    const { op, level } = current,
      previous = op.points.at(-1);
    const dx = x - (previous === undefined ? x : previous % w),
      dy = y - (previous === undefined ? y : Math.floor(previous / w));
    const distance = Math.hypot(dx, dy);
    if (previous !== undefined && distance < Math.max(1, radius / 4)) return;
    const steps = Math.max(1, Math.ceil(distance / (radius / 2)));
    const g = canvas.getContext('2d')!;
    for (let k = 1; k <= steps && op.points.length < 1024; k++) {
      const cx = x - Math.round(dx * (1 - k / steps)),
        cy = y - Math.round(dy * (1 - k / steps)),
        j = cy * w + cx;
      op.points.push(j);
      dab(t, w, op, j, level);
      const image = g.getImageData(cx - radius, cy - radius, 2 * radius + 1, 2 * radius + 1);
      for (let v = -radius; v <= radius; v++)
        for (let u = -radius; u <= radius; u++) {
          if (u * u + v * v >= radius * radius) continue;
          const cell = j + v * w + u,
            offset = ((v + radius) * (2 * radius + 1) + u + radius) * 4;
          const z = t.height[cell]!,
            shade = hillshade(t.height, w, cell);
          const color =
            z <= sea
              ? '#709ba5'
              : (table[t.paint[cell] ? t.paint[cell]! - 1 : t.zones[cell]!]?.color ?? '#adb478');
          for (let b = 0; b < 3; b++)
            image.data[offset + b] =
              parseInt(color.slice(1 + b * 2, 3 + b * 2), 16) + shade + (z - sea) / 700;
        }
      g.putImageData(image, cx - radius, cy - radius);
    }
  });
  const end = useEffectEvent(() => {
    const current = stroke.current;
    stroke.current = null;
    if (!current) return;
    if (active && ctx.can() && C.isStroke(current.op) && log.length < C.strokeLimit) log.push([current.op]);
    else {
      refresh((n) => n + 1);
      if (log.length >= C.strokeLimit)
        ctx.run(async () => {
          throw Error('Terrain stroke limit reached');
        });
    }
  });
  useEffect(() => {
    const node = map.getContainer();
    const leave = () => {
      hovered.current = -1;
      inspect('');
    };
    node.addEventListener('pointerleave', leave);
    if (active) {
      map.dragging.disable();
      node.classList.add('placing');
    }
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerdown', move);
    node.addEventListener('lostpointercapture', end);
    return () => {
      node.removeEventListener('pointerleave', leave);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerdown', move);
      node.removeEventListener('lostpointercapture', end);
      if (active) {
        map.dragging.enable();
        node.classList.remove('placing');
        stroke.current = null;
      }
    };
  }, [map, active]);
  return (
    <>
      <output className="floating terrain-info" aria-busy={!!status}>
        {status || info || 'Hover to inspect terrain'}
        {status && status !== 'Computing terrain…' && (
          <button onClick={() => refresh(revision + 1)}>Retry</button>
        )}
      </output>
      <details
        className="floating atlas-layers terrain-tools"
        onToggle={(e) => {
          if (!e.currentTarget.open) choose('');
        }}
      >
        <summary>Terrain · {atlas ? 'Atlas' : 'Natural'}</summary>
        <small>
          {base.template} · seed {base.seed} · v{base.version}
        </small>
        <label>
          Style
          <select
            aria-label="Style"
            value={atlas ? 'Atlas' : 'Natural'}
            onChange={(e) => style(e.target.value === 'Atlas')}
          >
            <option>Atlas</option>
            <option>Natural</option>
          </select>
        </label>
        {editable && (
          <>
            <label>
              Tool
              <select
                aria-label="Tool"
                disabled={blocked || !!status}
                value={tool}
                onChange={(e) => choose(e.target.value as typeof tool)}
              >
                <option value="">Explore</option>
                {[...C.brushes, 'Promote'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            {tool === 'Promote' ? (
              <>
                <label>
                  Link to
                  <select aria-label="Link to" value={target} onChange={(e) => link(e.target.value)}>
                    <option value="">Choose entity</option>
                    {ctx.entries
                      .filter((a) => a.id !== C.entityMeta(doc).id)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>
                <p>Click a river or lake to add a public feature named after the linked entity.</p>
              </>
            ) : (
              tool && (
                <label>
                  Radius · {radius}
                  <input
                    type="range"
                    min="1"
                    max="64"
                    value={radius}
                    onChange={(e) => size(+e.target.value)}
                  />
                </label>
              )
            )}
            {tool === 'Biome' && (
              <label>
                Biome
                <select aria-label="Biome" value={biome} onChange={(e) => select(+e.target.value)}>
                  {table.map((b, i) => (
                    <option key={i} value={i}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Winds
              <select
                aria-label="Winds"
                value={climate.wind}
                onChange={(e) => change({ wind: e.target.value as C.Climate['wind'] })}
              >
                {C.winds.map((w) => (
                  <option key={w}>{w}</option>
                ))}
              </select>
            </label>
            <label>
              Temperature {climate.temperature} °C
              <input
                type="range"
                min="-40"
                max="40"
                value={climate.temperature}
                onChange={(e) => change({ temperature: +e.target.value })}
              />
            </label>
            <label>
              Humidity {climate.humidity}%
              <input
                type="range"
                min="-100"
                max="100"
                value={climate.humidity}
                onChange={(e) => change({ humidity: +e.target.value })}
              />
            </label>
            <Biomes ctx={ctx} key={JSON.stringify(table)} table={table} />
          </>
        )}
      </details>
    </>
  );
}
