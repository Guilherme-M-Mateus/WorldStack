import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import * as L from 'leaflet';
import * as C from '@worldstack/core';
import type { Doc } from 'yjs';
import { editable, openMenu } from './menu.js';
import type { Context } from './workspace.js';

type View = { map: L.Map; width: number; height: number };
type Props = {
  ctx: Context;
  doc: Doc;
  gm: Doc | undefined;
  view: View;
  features: Map<string, C.MapFeature>;
  hiddenLayers: string[];
  hideLayers: (layers: string[]) => void;
  placing: boolean;
  snap:(point:L.LatLng,alt:boolean,pins:boolean)=>L.LatLng | undefined;
  setDrawing: (active: boolean) => void;
};
const defaults: C.MapSettings = { pixels: 1, unit: 'px', grid: 'none', size: 50, x: 0, y: 0 };
const tools = { Polygon: 'Region', Territory: 'Territory', LineString: 'Path', Label: 'Label', Fog: 'Fog' };
const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 }).format;

// Move only the printed names. The saved anchors stay fixed as the map zooms.
function arrangeLabels({ map, width, height }: View, labels: HTMLElement[]) {
  const rect = map.getContainer().getBoundingClientRect();
  const nw = map.latLngToContainerPoint([0, 0]);
  const se = map.latLngToContainerPoint([-height, width]);
  const left = rect.left + nw.x + 4, right = rect.left + se.x - 4;
  const top = rect.top + nw.y + 4, bottom = rect.top + se.y - 4;
  const occupied = Array.from(map.getContainer().querySelectorAll('.atlas-pin'), pin => pin.getBoundingClientRect());
  const boxes = labels.map(node => {
    const { x, y } = node.parentElement!.getBoundingClientRect();
    return new DOMRect(x - node.offsetWidth / 2, y - node.offsetHeight / 2, node.offsetWidth, node.offsetHeight);
  });
  boxes.forEach((box, i) => {
    const dx = box.width <= right - left ? Math.max(left - box.left, Math.min(0, right - box.right)) : 0;
    box.x += dx;
    const step = box.height + 4;
    const base = box.height <= bottom - top ? Math.max(top - box.top, Math.min(0, bottom - box.bottom)) : 0;
    const dy = [0, -step, step, -2 * step, 2 * step].map(offset => base + offset).find(offset =>
      box.top + offset >= top && box.bottom + offset <= bottom &&
      occupied.every(r => box.right + 4 < r.left || box.left > r.right + 4 ||
        box.bottom + offset + 3 < r.top || box.top + offset > r.bottom + 3)
    ) ?? base;
    labels[i]!.style.translate = dx + 'px ' + dy + 'px';
    box.y += dy;
    occupied.push(box);
  });
}

function Grid({ view: { map, width, height }, settings: s }: { view: View; settings: C.MapSettings }) {
  const d = useMemo(
    () =>
      s.grid === 'none' || s.pixels * s.size < 1
        ? ''
        : C.gridPath({ kind: s.grid, size: s.pixels * s.size, x: s.x, y: s.y, feet: 1 }, width, height),
    [s, width, height],
  );
  useEffect(() => {
    if (!d) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d);
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(path);
    const overlay = L.svgOverlay(svg, L.latLngBounds([0, 0], [-height, width]), {
      className: 'atlas-grid',
    }).addTo(map);
    return () => {
      overlay.remove();
    };
  }, [map, d, width, height]);
  return !d && s.grid !== 'none' ? <p>Grid too dense. Increase the cell size.</p> : null;
}

function Scale({ settings, doc, ctx }: { settings: C.MapSettings; doc: Doc; ctx: Context }) {
  return (
    <form
      key={JSON.stringify(settings)}
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        const next = {
          pixels: Number(f.get('pixels')),
          unit: String(f.get('unit')).trim(),
          grid: f.get('grid'),
          size: Number(f.get('size')),
          x: Number(f.get('x')),
          y: Number(f.get('y')),
        };
        if (ctx.can() && C.isMapSettings(next)) doc.getMap('map').set('settings', next);
      }}
    >
      <label>
        Unit
        <input
          name="unit"
          list="atlas-units"
          defaultValue={settings.unit}
          required
          pattern=".*\S.*"
          maxLength={24}
        />
      </label>
      <datalist id="atlas-units">
        <option>miles</option>
        <option>km</option>
        <option>px</option>
      </datalist>
      <label>
        Grid
        <select aria-label="Grid" name="grid" defaultValue={settings.grid}>
          <option value="none">None</option>
          <option value="square">Square</option>
          <option value="hex">Hex</option>
        </select>
      </label>
      {(
        [
          ['pixels', 'Pixels per unit'],
          ['size', 'Cell size (units)'],
          ['x', 'Offset X (px)'],
          ['y', 'Offset Y (px)'],
        ] as const
      ).map(([key, title]) => (
        <label key={key}>
          {title}
          <input
            type="number"
            step="any"
            name={key}
            required
            min={key === 'x' || key === 'y' ? -1e7 : 0.000001}
            max={key === 'x' || key === 'y' ? 1e7 : 1e9}
            defaultValue={settings[key]}
          />
        </label>
      ))}
      <button className="primary">Apply scale and grid</button>
    </form>
  );
}

export function MapLayers({ ctx, doc, gm, view, features, hiddenLayers, hideLayers, placing, setDrawing, snap }: Props) {
  const { map, width, height } = view;
  const { entries, can, world, visit } = ctx;
  const data = doc.getMap('map');
  const id = C.entityMeta(doc).id;
  const raw = data.get('settings');
  const settings = C.isMapSettings(raw) ? raw : defaults;
  const [grid, showGrid] = useState(true);
  const [tool, choose] = useState<keyof typeof tools | ''>('');
  const [points, draw] = useState<C.MapPoint[]>([]);
  const [target, link] = useState('');
  const [text, label] = useState('');
  const [speed, travel] = useState('');
  const [color, paint] = useState('#ac5129');
  const [secret, protect] = useState(false);
  const [recipient, select] = useState('');
  const [snapshot, setSnapshot] = useState<{ user: string; doc: Doc }>();
  useEffect(() => {
    if (!recipient || !can()) return;
    let active = true;
    ctx.run(async () => {
      const known = await world.named('known/' + recipient);
      if (active) setSnapshot({ user: recipient, doc: known });
    });
    return () => {
      active = false;
    };
  }, [recipient, world]);
  const [notice, report] = useState('');
  const players = ctx.members.filter((m) => m.role === 'player');
  const byId = new Map(entries.map((e) => [e.id, e]));
  const manager = C.manager(ctx.audience);
  const project = ([x, y]: C.MapPoint): L.LatLngTuple => [-y * height, x * width];
  const cursor = useRef<L.LatLng | undefined>(undefined);
  function change(next: typeof tool) {
    cursor.current = undefined;
    draw([]);
    if (hiddenLayers.includes(next)) hideLayers(hiddenLayers.filter(k => k !== next));
    choose(next);
    setDrawing(!!next);
  }
  const position = useEffectEvent((e:L.LeafletMouseEvent) =>
    tool === 'LineString' ? snap(e.latlng,e.originalEvent.altKey,true) ?? e.latlng : e.latlng);
  const add = useEffectEvent((e:L.LeafletMouseEvent) => {
    const latlng = position(e);
    if (!tool || !can() || placing || points.length >= 4096) return;
    const x = latlng.lng / width,
      y = -latlng.lat / height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return;
    draw((prev) => [...(tool === 'Label' ? [] : prev), [x, y]]);
  });
  useEffect(() => {
    map.on('click', add);
    return () => {
      map.off('click', add);
    };
  }, [map]);
  function finish() {
    if (!tool || !can() || !gm) return;
    const shape =
      tool === 'Label'
        ? { type: tool, coordinates: points[0], text: text.trim(), color }
        : tool === 'Polygon' || tool === 'Territory'
          ? { type: 'Polygon', coordinates: points, entityId: target, color, ...(tool === 'Territory' && { territory: true }) }
          : tool === 'LineString'
            ? { type: tool, coordinates: points, color, ...(speed && { speed: Number(speed) }) }
            : { type: tool, coordinates: points };
    if (!C.isMapShape(shape)) return;
    (secret && tool !== 'Fog' ? gm : doc).getMap('map').set('shape:' + C.newId(), shape);
    change('');
  }
  function reveal(key: string, feature: C.MapFeature) {
    const fog = feature.type === 'Fog';
    const source = fog ? data : gm?.getMap('map');
    const player = players.find((p) => p.userId === recipient);
    if (!source || !can() || (recipient && !player)) return;
    if (!confirm(`${fog ? 'Lift fog' : 'Reveal this feature'} for ${player?.username ?? 'everyone'}?`))
      return;
    ctx.run(async () => {
      const known = player && (await world.named('known/' + player.userId));
      if (!can() || source.get(key) !== feature) throw Error('Map changed. Try again.');
      if (known) {
        if (!ctx.sync?.canWrite('known/' + recipient)) throw Error('Permission lost');
        if (
          'entityId' in feature &&
          !C.getEntry(world.index, feature.entityId) &&
          !C.getEntry(known, feature.entityId)
        )
          throw Error('Share the linked entity with this player first.');
        if (!C.getEntry(world.index, id)) throw Error('Publish the map before sharing a layer.');
        known.getMap('maps').set(id + '/' + key, fog ? 'lifted' : feature);
      } else {
        if (!fog) data.set(key, feature);
        source.delete(key);
      }
      report((fog ? 'Fog lifted for ' : 'Feature revealed to ') + (player?.username ?? 'everyone'));
    });
  }
  function describe(f: C.MapFeature) {
    if ('entityId' in f)
      return ({ Point: 'Pin · ', LineString: 'Path · ', Polygon: f.type === 'Polygon' && f.territory ? 'Territory · ' : 'Region · ', Claim: 'Claim · ' })[f.type] + (byId.get(f.entityId)?.name ?? 'Unavailable');
    if (f.type === 'Label') return f.text;
    if (f.type === 'Fog') return 'Fog';
    const distance = C.pathLength(f.coordinates, width, height, settings.pixels);
    return (
      format(distance) + ' ' + settings.unit + (f.speed ? ' · ' + format(distance / f.speed) + ' h' : '')
    );
  }
  function remove(key: string) {
    if (can()) (gm?.getMap('map').has(key) ? gm : doc).getMap('map').delete(key);
  }
  function menu(e: MouseEvent | React.MouseEvent, key: string, f: C.MapFeature) {
    if (editable(e.target)) return;
    const hidden = !!gm?.getMap('map').has(key);
    const entity = 'entityId' in f ? byId.get(f.entityId) : undefined;
    const copy = f.type === 'Label' ? f.text : (entity?.name ?? describe(f));
    openMenu(
      e,
      [
        entity && { label: 'Open ' + entity.name, icon: 'book-open', onSelect: () => visit(entity.id) },
        can() && (hidden || f.type === 'Fog') && {
          label: f.type === 'Fog' ? 'Lift fog' : 'Reveal',
          icon: 'eye',
          onSelect: () => reveal(key, f),
        },
        f.type !== 'Fog' && {
          label: 'Copy ' + (f.type === 'Label' ? 'text' : entity ? 'name' : 'length'),
          icon: 'copy',
          onSelect: () => void navigator.clipboard.writeText(copy),
        },
        can() && f.type !== 'Fog' && f.type !== 'Point' && 'separator',
        can() && f.type !== 'Fog' && f.type !== 'Point' && {
          label: 'Remove',
          icon: 'trash',
          danger: true,
          onSelect: () => remove(key),
        },
      ],
      f.type === 'Fog' ? 'Fog' : describe(f),
    );
  }
  const onMenu = useEffectEvent(menu);
  // Workspace also renders on an idle timer. Only redraw when the document, date or tool changes.
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    const labels: HTMLElement[] = [];
    const pane = map.getPane('fog') ?? map.createPane('fog');
    pane.style.zIndex = '680';
    pane.style.pointerEvents = manager ? 'none' : 'auto';
    for (const [key, f] of features) {
      if (f.type === 'Point' || f.type === 'Claim') continue; // claims draw in the terrain layer
      if (f.type === 'Fog') {
        L.polygon(f.coordinates.map(project), {
          pane: 'fog',
          weight: 0,
          fillColor: '#1e2125',
          fillOpacity: manager ? 0.48 : 1,
          interactive: !manager,
        }).addTo(group);
        continue;
      }
      if (hiddenLayers.includes(f.type === 'Polygon' && f.territory ? 'Territory' : f.type)) continue;
      if (f.type === 'Label') {
        const node = document.createElement('span');
        labels.push(node);
        node.textContent = f.text;
        node.style.color = f.color;
        const icon = L.divIcon({ html: node, className: 'atlas-label', iconSize: [0, 0] });
        L.marker(project(f.coordinates), { icon, interactive: !tool && !placing, keyboard: false })
          .on('contextmenu', (ev: L.LeafletMouseEvent) => onMenu(ev.originalEvent, key, f))
          .addTo(group);
        continue;
      }
      if ('entityId' in f && !byId.has(f.entityId)) continue;
      const coords = f.coordinates.map(project);
      const layer =
        f.type === 'Polygon'
          ? L.polygon(coords, { color: f.color, weight: 2, fillOpacity: f.territory ? 0.2 : 0.09, dashArray: f.territory ? '7 5' : undefined, className: f.territory ? 'atlas-territory' : 'atlas-region' })
          : L.polyline(coords, { color: f.color, weight: 4 });
      const tip = document.createElement('span');
      tip.textContent = describe(f);
      layer.on('contextmenu', (ev: L.LeafletMouseEvent) => onMenu(ev.originalEvent, key, f));
      layer.bindTooltip(tip, { sticky: true }).addTo(group);
      if ('entityId' in f)
        layer.on('click', () => {
          if (!tool && !placing) visit(f.entityId!);
        });
    }
    const coords = points.map(project);
    if (coords.length) {
      L.polyline(coords, { color, dashArray: '5 5', interactive: false }).addTo(group);
      for (const p of coords) L.circleMarker(p, { radius: 4, color, interactive: false }).addTo(group);
    }
    const arrange = () => arrangeLabels(view, labels);
    if (labels.length) {
      arrange();
      map.on('zoomend', arrange);
    }
    return () => {
      map.off('zoomend', arrange);
      group.remove();
    };
  }, [map, ctx.revision, ctx.now?.day, points, tool, color, placing, manager, settings, hiddenLayers]);

  useEffect(() => {
    if (!tool) return;
    const escape = (e:KeyboardEvent) => { if (e.key === 'Escape') change(''); };
    window.addEventListener('keydown',escape);
    return () => window.removeEventListener('keydown',escape);
  },[tool]);
  // Live label preview: follows the cursor until the first click, then stays on the clicked point.
  useEffect(() => {
    if (tool !== 'Label') return;
    const node = document.createElement('span');
    node.textContent = text.trim() || 'Label text';
    node.style.color = color;
    const icon = L.divIcon({ html: node, className: 'atlas-label atlas-label-preview', iconSize: [0, 0] });
    const marker = L.marker([0, 0], { icon, interactive: false, keyboard: false, zIndexOffset: 1000 });
    const show = (at: L.LatLngExpression | undefined) => at && marker.setLatLng(at).addTo(map);
    const follow = (e: L.LeafletMouseEvent) => {
      cursor.current = e.latlng;
      if (!points.length) show(e.latlng);
    };
    const leave = () => points.length || marker.remove();
    show(points[0] ? project(points[0]) : cursor.current);
    map.on('mousemove', follow).on('mouseout', leave);
    return () => {
      map.off('mousemove', follow).off('mouseout', leave);
      marker.remove();
    };
  }, [map, tool, text, color, points]);
  // Dashed segment from the last point to the cursor while drawing a region or path.
  useEffect(() => {
    const last = points[points.length - 1];
    if ((tool !== 'Polygon' && tool !== 'Territory' && tool !== 'LineString') || !last) return;
    const from = project(last);
    const line = L.polyline([from, from], { color, dashArray: '2 6', interactive: false }).addTo(map);
    const follow = (e: L.LeafletMouseEvent) => line.setLatLngs([from, position(e)]);
    map.on('mousemove', follow);
    return () => {
      map.off('mousemove', follow);
      line.remove();
    };
  }, [map, tool, points, color]);

  return (
    <details
      className="floating atlas-layers"
      onContextMenu={(e) => {
        if (editable(e.target)) return;
        openMenu(
          e,
          [
            settings.grid !== 'none' && { label: grid ? 'Hide grid' : 'Show grid', icon: 'eye', onSelect: () => showGrid(!grid) },
            !!tool && points.length > 0 && { label: 'Undo last point', icon: 'undo', onSelect: () => draw(points.slice(0, -1)) },
            !!tool && { label: 'Cancel drawing', icon: 'close', onSelect: () => change('') },
          ],
          'Layers',
        );
      }}
      onToggle={(e) => {
        if (!e.currentTarget.open) change('');
      }}
    >
      <summary>Layers &amp; scale</summary>
      {grid && <Grid view={view} settings={settings} />}
      <div className="row">
        <span>
          {settings.pixels} px / {settings.unit}
        </span>
        {settings.grid !== 'none' && (
          <label>
            <input type="checkbox" checked={grid} onChange={(e) => showGrid(e.target.checked)} /> Show grid
          </label>
        )}
      </div>
      <div className="atlas-visibility" role="group" aria-label="Visible layers">
        {Object.entries({ Point: 'Pins', Label: 'Labels', Polygon: 'Regions', Territory: 'Territories', LineString: 'Paths' }).map(([key, name]) => (
          <label key={key} title={key === 'Territory' ? 'Includes terrain claims' : undefined}>
            <input type="checkbox" checked={!hiddenLayers.includes(key)}
              onChange={e => hideLayers(e.target.checked ? hiddenLayers.filter(k => k !== key) : [...hiddenLayers, key])} />
            {name}
          </label>
        ))}
      </div>
      {can() && gm && (
        <>
          <details>
            <summary>Scale and grid</summary>
            <Scale {...{ settings, doc, ctx }} />
          </details>
          <label>
            Draw
            <select
              aria-label="Draw"
              disabled={placing}
              value={tool}
              onChange={(e) => change(e.target.value as typeof tool)}
            >
              <option value="">Choose a layer…</option>
              {Object.entries(tools).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {tool && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                finish();
              }}
            >
              {(tool === 'Polygon' || tool === 'Territory') && (
                <label>
                  {tool === 'Territory' ? 'Claimed by' : 'Region entity'}
                  <select
                    aria-label={tool === 'Territory' ? 'Claimed by' : 'Region entity'}
                    required
                    value={target}
                    onChange={(e) => link(e.target.value)}
                  >
                    <option value="">Choose…</option>
                    {entries
                      .filter((e) => e.id !== id)
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {tool === 'Label' && (
                <label>
                  Label text
                  <input
                    required
                    pattern=".*\S.*"
                    maxLength={200}
                    value={text}
                    onChange={(e) => label(e.target.value)}
                  />
                </label>
              )}
              {tool === 'LineString' && (
                <label>
                  Speed ({settings.unit}/h)
                  <input
                    type="number"
                    min="0.000001"
                    max="1000000000"
                    step="any"
                    placeholder="Optional"
                    value={speed}
                    onChange={(e) => travel(e.target.value)}
                  />
                </label>
              )}
              {tool !== 'Fog' ? (
                <div className="row">
                  <label>
                    Colour
                    <input type="color" value={color} onChange={(e) => paint(e.target.value)} />
                  </label>
                  <label>
                    <input type="checkbox" checked={secret} onChange={(e) => protect(e.target.checked)} /> GM
                    only
                  </label>
                </div>
              ) : (
                <p>Fog masks the shared image. Use GM only for secrets.</p>
              )}
              <span>
                Click the map{' '}
                {tool === 'Label' ? 'to position the label' : 'to add points · ' + points.length}
              </span>
              <div className="row">
                <button type="button" disabled={!points.length} onClick={() => draw(points.slice(0, -1))}>
                  Undo point
                </button>
                <button
                  className="primary"
                  disabled={points.length < (tool === 'Label' ? 1 : tool === 'LineString' ? 2 : 3)}
                >
                  Finish {tools[tool].toLowerCase()}
                </button>
              </div>
            </form>
          )}
          {players.length > 0 && (
            <label>
              Reveal to
              <select aria-label="Reveal to" value={recipient} onChange={(e) => select(e.target.value)}>
                <option value="">Everyone</option>
                {players.map((p) => (
                  <option key={p.userId} value={p.userId}>
                    {p.username}
                  </option>
                ))}
              </select>
            </label>
          )}
          {notice && <span role="status">{notice}</span>}
        </>
      )}
      {[...features].map(([key, f]) => {
        const hidden = gm?.getMap('map').has(key);
        if (
          (f.type === 'Point' && !hidden) ||
          (f.type === 'Fog' && !manager) ||
          ('entityId' in f && !byId.has(f.entityId) && !manager)
        )
          return null;
        const previous = snapshot?.user === recipient && snapshot.doc.getMap('maps').get(id + '/' + key);
        const shared = previous && (previous === 'lifted' || C.sameValue(previous, f));
        return (
          <div key={key} className="row layer-item" onContextMenu={(e) => menu(e, key, f)}>
            {!manager && !data.has(key) && <small>Known to you</small>}
            {hidden && '🔒'}
            {'entityId' in f && byId.has(f.entityId) ? (
              <button onClick={() => visit(f.entityId!)}>{describe(f)}</button>
            ) : (
              <span>{describe(f)}</span>
            )}
            {can() && (
              <>
                {(hidden || f.type === 'Fog') && (
                  <button disabled={!!shared} onClick={() => reveal(key, f)}>
                    {shared ? 'Shared' : previous ? 'Update reveal' : hidden ? 'Reveal' : 'Lift fog'}
                  </button>
                )}
                {f.type !== 'Fog' && f.type !== 'Point' && (
                  <button
                    aria-label={'Remove ' + describe(f)}
                    onClick={() => remove(key)}
                  >
                    Remove
                  </button>
                )}
              </>
            )}
          </div>
        );
      })}
    </details>
  );
}
