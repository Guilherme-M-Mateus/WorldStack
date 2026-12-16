import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as C from '@worldstack/core';
import { Icon } from './icon.js';
import type { Context } from './workspace.js';

const COLORS = ['#a3392f', '#2f5fa3', '#3f8a4a', '#8a6d2f', '#6b3fa3'];
type Props = { ctx: Context; map: C.BattleMap; save: (next: C.BattleMap) => void; remove: () => void };
type View = { leaflet: L.Map; url: string; width: number; height: number };
type Draft = Omit<C.BattleToken, 'id' | 'x' | 'y'>;

export function BattleMapView({ ctx, map, save, remove }: Props) {
  const { world, entries, run, visit } = ctx;
  const container = useRef<HTMLDivElement>(null);
  const [svg] = useState(() => document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  const [view, setView] = useState<View>();
  const [retry, reload] = useState(0);
  const [token, setToken] = useState<Draft>({ label: '', cells: 1, color: COLORS[0]! });
  const [placing, setPlacing] = useState(false);
  const editable = world.health.ok && world.access === 'readwrite';
  const cell = map.grid?.size ?? 50;

  const toImage = (leaflet: L.Map, e: MouseEvent): [number, number] => {
    const p = leaflet.mouseEventToLatLng(e);
    return [p.lng, -p.lat];
  };
  const fit = (v: View, x: number, y: number, cells: number): [number, number] => {
    const [sx, sy] = C.snap(map.grid, x, y, cells);
    return [Math.min(Math.max(sx, 0), v.width), Math.min(Math.max(sy, 0), v.height)];
  };

  const place = useEffectEvent((e: L.LeafletMouseEvent) => {
    if (!placing || !view || !editable || !token.label.trim()) return;
    const [x, y] = fit(view, e.latlng.lng, -e.latlng.lat, token.cells);
    save({ ...map, tokens: [...map.tokens, { ...token, label: token.label.trim(), id: C.newId(), x, y }] });
    setPlacing(false);
  });

  useEffect(() => {
    let live = true;
    let url = '';
    const node = container.current!;
    const leaflet = L.map(node, { crs: L.CRS.Simple, minZoom: -10, maxZoom: 5, zoomSnap: 0, attributionControl: false });
    const observer = new ResizeObserver(() => leaflet.invalidateSize());
    observer.observe(node);
    leaflet.on('click', place);
    run(async () => {
      const bytes = await world.readAsset(map.image);
      if (!live) return;
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!live) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      const bounds = L.latLngBounds([0, 0], [-height, width]);
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      L.svgOverlay(svg, bounds, { interactive: false }).addTo(leaflet);
      leaflet.fitBounds(bounds).setMaxBounds(bounds.pad(0.5));
      setView({ leaflet, url, width, height });
    });
    return () => {
      live = false;
      observer.disconnect();
      leaflet.remove();
      URL.revokeObjectURL(url);
      setView(undefined);
    };
  }, [map.image, retry]);

  function setGrid(change: Partial<C.BattleGrid> | null) {
    const grid = change === null ? null : { ...(map.grid ?? { kind: 'square', size: 70, x: 0, y: 0, feet: 5 }), ...change };
    if (grid === null || C.isBattleGrid(grid)) save({ ...map, grid });
  }
  const linked = new Map(entries.map((e) => [e.id, e]));

  return (
    <section className="battle">
      <div ref={container} className={'map-view' + (placing ? ' placing' : '')} role="region" aria-label={map.name} />
      {view && createPortal(
        <>
          <image href={view.url} width={view.width} height={view.height} />
          <path className="grid" d={C.gridPath(map.grid, view.width, view.height)} vectorEffect="non-scaling-stroke" />
          {map.tokens.map((t) => (
            <Token
              key={t.id}
              token={t}
              cell={cell}
              editable={editable}
              toImage={(e) => toImage(view.leaflet, e)}
              move={(x, y) => {
                const [fx, fy] = fit(view, x, y, t.cells);
                save({ ...map, tokens: map.tokens.map((o) => (o.id === t.id ? { ...o, x: fx, y: fy } : o)) });
              }}
              open={() => t.ref?.kind === 'entity' && linked.has(t.ref.id) && visit(t.ref.id)}
            />
          ))}
        </>,
        svg,
      )}
      <div className="battle-dock">
        <details className="pins floating" open>
          <summary>
            <Icon name="map-pin" /> Tokens · {map.tokens.length}
          </summary>
          {editable && (
            <div className="row">
              <input
                placeholder="Token label"
                value={token.label}
                maxLength={100}
                onChange={(e) => setToken({ ...token, label: e.target.value })}
              />
              <select aria-label="Token size" value={token.cells} onChange={(e) => setToken({ ...token, cells: Number(e.target.value) })}>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}×{n}</option>)}
              </select>
              <select aria-label="Token colour" value={token.color} onChange={(e) => setToken({ ...token, color: e.target.value })}>
                {COLORS.map((c) => <option key={c} value={c} style={{ color: c }}>■ {c}</option>)}
              </select>
              <select
                aria-label="Token links to"
                value={token.ref?.id ?? ''}
                onChange={(e) => {
                  const { ref: _, ...rest } = token;
                  setToken(e.target.value ? { ...rest, ref: { kind: 'entity', id: e.target.value } } : rest);
                }}
              >
                <option value="">No link</option>
                {entries.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
              <button className="primary" disabled={!token.label.trim() || !view} aria-pressed={placing} onClick={() => setPlacing(!placing)}>
                Place token
              </button>
              {placing && <span>Click the map to place it</span>}
            </div>
          )}
          {map.tokens.map((t) => (
            <div key={t.id} className="row">
              <span style={{ color: t.color }}>●</span>
              {t.ref?.kind === 'entity' && linked.has(t.ref.id) ? (
                <button onClick={() => visit(t.ref!.id)}>{t.label}</button>
              ) : (
                <span>{t.label}</span>
              )}
              {editable && (
                <button aria-label={'Remove token ' + t.label} onClick={() => save({ ...map, tokens: map.tokens.filter((o) => o.id !== t.id) })}>
                  <Icon name="trash" /> Remove
                </button>
              )}
            </div>
          ))}
        </details>
        <div className="row floating battle-tools">
          <small title="Battle maps are kept on this computer only and are never shown to players">GM only · this computer</small>
          <label>
            Grid
            <select
              aria-label="Grid"
              value={map.grid?.kind ?? ''}
              disabled={!editable}
              onChange={(e) => setGrid(e.target.value ? { kind: e.target.value as 'square' | 'hex' } : null)}
            >
              <option value="">None</option>
              <option value="square">Square</option>
              <option value="hex">Hex</option>
            </select>
          </label>
          {map.grid && (
            <span key={map.id + map.grid.kind} className="row">
              {([['size', 'Cell size (px)'], ['x', 'Offset X'], ['y', 'Offset Y'], ['feet', 'Feet per cell']] as const).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    type="number"
                    aria-label={label}
                    defaultValue={map.grid![key]}
                    disabled={!editable}
                    onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setGrid({ [key]: e.target.valueAsNumber } as Partial<C.BattleGrid>)}
                  />
                </label>
              ))}
            </span>
          )}
          <input
            aria-label="Tags"
            placeholder="Tags, comma separated"
            defaultValue={map.tags.join(', ')}
            disabled={!editable}
            onBlur={(e) => {
              const tags = [...new Set(e.target.value.split(',').map((t) => t.trim()).filter(Boolean))].slice(0, 20);
              if (!tags.every((t) => t.length <= 40)) return;
              e.target.value = tags.join(', ');
              save({ ...map, tags });
            }}
          />
          {view ? (
            <button onClick={() => view.leaflet.fitBounds([[0, 0], [-view.height, view.width]])}>
              <Icon name="expand" /> Fit map
            </button>
          ) : (
            <button onClick={() => reload(retry + 1)}>Reload image</button>
          )}
          {editable && (
            <button onClick={remove}>
              <Icon name="trash" /> Delete battle map
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Token({ token, cell, editable, toImage, move, open }: {
  token: C.BattleToken;
  cell: number;
  editable: boolean;
  toImage: (e: MouseEvent) => [number, number];
  move: (x: number, y: number) => void;
  open: () => void;
}) {
  const ref = useRef<SVGGElement>(null);
  const [at, setAt] = useState<[number, number]>();
  const onMove = useEffectEvent(move);
  const onOpen = useEffectEvent(open);
  const where = useEffectEvent(toImage);
  // Native listeners on the token run before Leaflet's on the map container, so a token drag never pans the map.
  useLayoutEffect(() => {
    const el = ref.current!;
    L.DomEvent.disableClickPropagation(el as unknown as HTMLElement);
    let start: { x: number; y: number } | undefined;
    const down = (e: PointerEvent) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY };
      if (editable) el.setPointerCapture(e.pointerId);
    };
    const over = (e: PointerEvent) => {
      if (start && editable) setAt(where(e));
    };
    const up = (e: PointerEvent) => {
      if (!start) return;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4;
      start = undefined;
      setAt(undefined);
      if (moved && editable) onMove(...where(e));
      else onOpen();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', over);
    el.addEventListener('pointerup', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', over);
      el.removeEventListener('pointerup', up);
    };
  }, [editable]);
  const [x, y] = at ?? [token.x, token.y];
  const radius = (token.cells * cell) / 2 - cell * 0.06;
  return (
    <g ref={ref} className="token" data-token={token.id} transform={`translate(${x} ${y})`}>
      <title>{token.label}</title>
      <circle r={radius} fill={token.color} />
      <text fontSize={cell * 0.38}>{token.label.slice(0, 2)}</text>
    </g>
  );
}
