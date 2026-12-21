import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as C from '@worldstack/core';
import { dropTarget } from './drag.js';
import { Icon } from './icon.js';
import { editable as isEditable, openMenu } from './menu.js';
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
  const linked = new Map(entries.map((e) => [e.id, e]));
  // Object URL of the face each token shows: its own image, else its linked entity's.
  const [faces, setFaces] = useState<Record<string, string>>({});
  const faceKey = map.tokens.map((t) => t.id + (t.image ?? t.ref?.id ?? '')).join();
  useEffect(() => {
    let live = true;
    const urls: string[] = [];
    (async () => {
      const out: Record<string, string> = {};
      const cache = new Map<string, string | undefined>();
      for (const t of map.tokens) {
        try {
          const hash = t.image ?? (t.ref?.kind === 'entity' && C.getEntry(world.index, t.ref.id) ? C.entityImage(world.index, t.ref.id, await world.entity(t.ref.id)) : undefined);
          if (!hash) continue;
          if (!cache.has(hash)) {
            const url = URL.createObjectURL(new Blob([new Uint8Array(await world.readAsset(hash))]));
            urls.push(url);
            cache.set(hash, url);
          }
          out[t.id] = cache.get(hash)!;
        } catch { /* a missing image falls back to the coloured disc */ }
      }
      if (live) setFaces(out);
    })();
    return () => {
      live = false;
      setTimeout(() => urls.forEach(URL.revokeObjectURL), 1000);
    };
  }, [faceKey, world]);
  function pickImage(t: C.BattleToken) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      run(async () => {
        if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024) throw Error('Choose a PNG, JPEG or WebP up to 16 MiB');
        const image = await world.putAsset(new Uint8Array(await file.arrayBuffer()), file.type.slice(6));
        save({ ...map, tokens: map.tokens.map((o) => (o.id === t.id ? { ...o, image } : o)) });
      });
    };
    input.click();
  }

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

  // Dropping an entity places a token linked to it, using the size and colour chosen in the token form.
  function tokenAt(id: string, e: React.DragEvent) {
    const entity = linked.get(id);
    if (!view || !editable || !entity) return;
    const [x, y] = fit(view, ...toImage(view.leaflet, e.nativeEvent), token.cells);
    save({ ...map, tokens: [...map.tokens, { label: entity.name.slice(0, 100), cells: token.cells, color: token.color, ref: { kind: 'entity', id }, id: C.newId(), x, y }] });
  }
  const removeToken = (id: string) => save({ ...map, tokens: map.tokens.filter((o) => o.id !== id) });
  const tokenMenu = (e: MouseEvent | React.MouseEvent, t: C.BattleToken) => {
    const linkedId = t.ref?.kind === 'entity' && linked.has(t.ref.id) ? t.ref.id : '';
    openMenu(e, [
      !!linkedId && { label: 'Open ' + linked.get(linkedId)!.name, icon: 'book-open', onSelect: () => visit(linkedId) },
      { label: 'Copy name', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(t.label) },
      editable && 'separator',
      editable && { label: 'Set image…', icon: 'upload', onSelect: () => pickImage(t) },
      editable && !!t.image && { label: 'Use entity image', icon: 'undo', onSelect: () => save({ ...map, tokens: map.tokens.map((o) => { const { image: _, ...rest } = o; return o.id === t.id ? rest : o; }) }) },
      editable && 'separator',
      editable && { label: 'Remove token', icon: 'trash', danger: true, onSelect: () => removeToken(t.id) },
    ], t.label);
  };
  const background = useEffectEvent((ev: L.LeafletMouseEvent) => {
    const t = ev.originalEvent.target;
    if (ev.originalEvent.defaultPrevented || isEditable(t) || (t instanceof Element && t.closest('[data-token]'))) return;
    const leaflet = ev.target as L.Map;
    openMenu(ev.originalEvent, [
      placing && editable && { label: 'Place token here', icon: 'map-pin', onSelect: () => place(ev) },
      placing && { label: 'Cancel placing', icon: 'close', onSelect: () => setPlacing(false) },
      { label: 'Centre here', icon: 'map', onSelect: () => leaflet.panTo(ev.latlng) },
      { label: 'Zoom in', icon: 'plus', onSelect: () => leaflet.setZoomAround(ev.latlng, leaflet.getZoom() + 1) },
      { label: 'Zoom out', icon: 'shrink', onSelect: () => leaflet.setZoomAround(ev.latlng, leaflet.getZoom() - 1) },
      view && { label: 'Fit map', icon: 'expand', onSelect: () => leaflet.fitBounds([[0, 0], [-view.height, view.width]]) },
      editable && 'separator',
      editable && { label: 'Delete battle map', icon: 'trash', danger: true, onSelect: remove },
    ], map.name);
  });
  useEffect(() => {
    let live = true;
    let url = '';
    const node = container.current!;
    const leaflet = L.map(node, { crs: L.CRS.Simple, minZoom: -10, maxZoom: 5, zoomSnap: 0, attributionControl: false });
    const observer = new ResizeObserver(() => leaflet.invalidateSize());
    observer.observe(node);
    leaflet.on('click', place);
    leaflet.on('contextmenu', background);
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

  return (
    <section className="battle">
      <div
        ref={container}
        className={'map-view' + (placing ? ' placing' : '')}
        role="region"
        aria-label={map.name}
        data-drop="Drop to place a token"
        {...dropTarget(tokenAt, () => !!view && editable)}
      />
      {view && createPortal(
        <>
          <image href={view.url} width={view.width} height={view.height} />
          <path className="grid" d={C.gridPath(map.grid, view.width, view.height)} vectorEffect="non-scaling-stroke" />
          {map.tokens.map((t) => (
            <Token
              key={t.id}
              token={t}
              face={faces[t.id]}
              cell={cell}
              editable={editable}
              toImage={(e) => toImage(view.leaflet, e)}
              move={(x, y) => {
                const [fx, fy] = fit(view, x, y, t.cells);
                save({ ...map, tokens: map.tokens.map((o) => (o.id === t.id ? { ...o, x: fx, y: fy } : o)) });
              }}
              open={() => t.ref?.kind === 'entity' && linked.has(t.ref.id) && visit(t.ref.id)}
              menu={(e) => tokenMenu(e, t)}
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
            <div key={t.id} className="row" onContextMenu={(e) => tokenMenu(e, t)}>
              <span style={{ color: t.color }}>●</span>
              {t.ref?.kind === 'entity' && linked.has(t.ref.id) ? (
                <button onClick={() => visit(t.ref!.id)}>{t.label}</button>
              ) : (
                <span>{t.label}</span>
              )}
              {editable && (
                <button aria-label={'Remove token ' + t.label} onClick={() => removeToken(t.id)}>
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

function Token({ token, face, cell, editable, toImage, move, open, menu }: {
  token: C.BattleToken;
  face?: string | undefined;
  cell: number;
  editable: boolean;
  toImage: (e: MouseEvent) => [number, number];
  move: (x: number, y: number) => void;
  open: () => void;
  menu: (e: MouseEvent) => void;
}) {
  const ref = useRef<SVGGElement>(null);
  const [at, setAt] = useState<[number, number]>();
  const onMove = useEffectEvent(move);
  const onOpen = useEffectEvent(open);
  const where = useEffectEvent(toImage);
  const onMenu = useEffectEvent(menu);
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
    el.addEventListener('contextmenu', onMenu);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', over);
    el.addEventListener('pointerup', up);
    return () => {
      el.removeEventListener('contextmenu', onMenu);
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
      {face ? (
        <>
          <clipPath id={'face-' + token.id}><circle r={radius} /></clipPath>
          <image href={face} x={-radius} y={-radius} width={radius * 2} height={radius * 2} preserveAspectRatio="xMidYMid slice" clipPath={`url(#face-${token.id})`} />
          <circle r={radius} fill="none" stroke={token.color} strokeWidth={cell * 0.05} />
        </>
      ) : <text fontSize={cell * 0.38}>{token.label.slice(0, 2)}</text>}
    </g>
  );
}
