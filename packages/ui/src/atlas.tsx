import { CityLayer, createCity, cityPrefill, linkedCity, pendingCity, withRoads } from './city.js';
import { CityForm } from './city-form.js';
import { Generate, TerrainLayer } from './terrain.js';
import { H, W } from '@worldstack/core/geo';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as C from '@worldstack/core';
import { addTiles, makeTiles } from './map-tiles.js';
import { MapLayers } from './map-layers.js';
import { Icon } from './icon.js';
import { editable, openMenu } from './menu.js';
import { dropTarget } from './drag.js';
import { createPortal } from 'react-dom';
import { Doc } from 'yjs';
import type { Context } from './workspace.js';

type Props = { ctx: Context; doc: Doc; entry: C.IndexEntry; gm: Doc | undefined };

export function Atlas(props: Props) {
  const { ctx, doc } = props;
  const data = doc.getMap('map');
  const base = data.get('base');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (C.isMapBase(base)) {
    // A regenerated world keeps the viewport.
    const key = base.kind === 'image' ? base.hash : props.entry.id;
    return <ImageMap key={key} {...props} base={base} />;
  }
  if (!ctx.can()) return <p>No map image yet.</p>;
  return (
    <section className="empty upload">
      <h2>{props.entry.name}</h2>
      <small>Map image · visible to all world members</small>
      <label>
        {busy ? 'Preparing map…' : 'Choose a PNG, JPEG or WebP up to 16 MiB'}
        <input
          type="file"
          aria-label="Map image"
          accept="image/png,image/jpeg,image/webp"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file || !ctx.can()) return;
            setBusy(true);
            ctx.run(async () => {
              const url = URL.createObjectURL(file);
              try {
                if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024)
                  throw Error('Choose a PNG, JPEG or WebP up to 16 MiB');
                const image = new Image();
                image.src = url;
                await image.decode();
                const tiles = await makeTiles(image, ctx.world, () => mounted.current && ctx.can());
                const bytes = new Uint8Array(await file.arrayBuffer());
                if (!mounted.current || !ctx.can()) return;
                const hash = await ctx.world.putAsset(bytes, file.type.slice(6));
                if (mounted.current && ctx.can() && !data.has('base'))
                  data.set('base', { kind: 'image', hash, ...(tiles && { tiles }) });
              } finally {
                URL.revokeObjectURL(url);
                setBusy(false);
              }
            });
          }}
        />
      </label>
      {!busy && <Generate ctx={ctx} doc={doc} />}
    </section>
  );
}

function ImageMap({ ctx, doc, entry, gm, base }: Props & { base: C.MapBase }) {
  const siteReader = useRef<((x:number,y:number) => C.Site) | null>(null);
  const [cityMode, placeCity] = useState(false);
  const [spot, setSpot] = useState<{coordinates:C.Point; site:C.Site;notice?:string;entity?:C.IndexEntry;initialName?:string;population?:number}>();
  const [created, navigate] = useState('');
  const [cityMap, setCityMap] = useState<L.Map>();
  useEffect(() => {
    if (created && ctx.entries.some(e => e.id === created)) ctx.visit(created);
  }, [created, ctx.entries]);
  useEffect(() => {
    const cancel = (e: KeyboardEvent) => { if (e.key === 'Escape') { placeCity(false); select(''); } };
    window.addEventListener('keydown',cancel);
    return () => window.removeEventListener('keydown',cancel);
  }, []);
  const [secret, setSecret] = useState(false);
  const [editing, setEditing] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [missing, setMissing] = useState(false);
  const [hiddenLayers, hideLayers] = useState<string[]>([]);
  const features = C.mapFeatures(doc, gm, ctx.view.known);
  const container = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<{ map: L.Map; width: number; height: number }>();
  const [target, select] = useState('');
  const [retry, reload] = useState(0);
  const [moving, setMoving] = useState(false);
  const { world, entries, can, visit, now } = ctx;
  const resolve = C.resolver(world.index);
  const options = entries.filter((e) => e.id !== entry.id);
  const placing = can() && options.some((e) => e.id === target);
  // Leaflet adds container classes that must survive tool changes.
  useLayoutEffect(() => {
    container.current?.classList.toggle('placing', placing || drawing || cityMode || editing);
  }, [placing, drawing, cityMode, editing]);
  function pinAt(entityId: string, latlng: L.LatLng) {
    if (!view || !can() || !options.some((e) => e.id === entityId)) return;
    const pin: C.MapPin = {
      type: 'Point',
      entityId,
      coordinates: [latlng.lng / view.width, -latlng.lat / view.height],
    };
    if (moving && now) pin.from = now;
    if (!C.isMapPin(pin)) return;
    const destination = secret ? gm : doc;
    if (destination) destination.getMap('map').set('pin:' + C.newId(), pin);
  }
  const place = useEffectEvent((e:L.LeafletMouseEvent) => {
    if (!placing && !cityMode) return;
    const latlng = snap(e.latlng,e.originalEvent.altKey) ?? e.latlng;
    if (cityMode && view && can()) {
      const x = latlng.lng, y = -latlng.lat;
      if (x < 0 || y < 0 || x > view.width || y > view.height) return;
      startCity([x/view.width,y/view.height]);
      return;
    }
    if (!placing) return;
    pinAt(target, latlng);
    select('');
  });
  const background = useEffectEvent((ev: L.LeafletMouseEvent) => {
    const t = ev.originalEvent.target;
    // Pins, features and inputs have their own menus.
    if (ev.originalEvent.defaultPrevented || editable(t) || (t instanceof Element && t.closest('[data-entity]'))) return;
    const map = ev.target as L.Map;
    openMenu(ev.originalEvent, [
      placing && { label: 'Place pin here', icon: 'map-pin', onSelect: () => place(ev) },
      placing && { label: 'Cancel placing', icon: 'close', onSelect: () => select('') },
      { label: 'Centre here', icon: 'map', onSelect: () => map.panTo(ev.latlng) },
      { label: 'Zoom in', icon: 'plus', onSelect: () => map.setZoomAround(ev.latlng, map.getZoom() + 1) },
      { label: 'Zoom out', icon: 'shrink', onSelect: () => map.setZoomAround(ev.latlng, map.getZoom() - 1) },
      view && {
        label: 'Fit map',
        icon: 'expand',
        onSelect: () => map.fitBounds([[0, 0], [-view.height, view.width]]),
      },
    ], entry.name);
  });
  useEffect(() => {
    let live = true;
    let url = '';
    const node = container.current!;
    const map = L.map(node, {
      crs: L.CRS.Simple,
      minZoom: -10,
      maxZoom: 5,
      zoomSnap: 0,
      attributionControl: false,
    });
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(node);
    map.on('click', place);
    map.on('contextmenu', background);
    ctx.run(async () => {
      setMissing(false);
      if (base.kind === 'terrain') {
        const width = W, height = H;
        const bounds = L.latLngBounds([0, 0], [-height, width]);
        map.fitBounds(bounds).setMaxBounds(bounds.pad(0.5));
        setView({ map, width, height });
        return;
      }
      if (base.kind === 'city') {
        setCityMap(map);
        return;
      }
      const { hash, tiles } = base;
      if (tiles) {
        const { width, height } = tiles;
        const bounds = L.latLngBounds([0, 0], [-height, width]);
        map.fitBounds(bounds).setMaxBounds(bounds.pad(0.5));
        addTiles(map, tiles, world, bounds).on('tileerror', () => { if (live) setMissing(true); });
        setView({ map, width, height });
        return;
      }
      const bytes = await world.readAsset(hash);
      if (!live) return;
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!live) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      const bounds = L.latLngBounds([0, 0], [-height, width]);
      L.imageOverlay(url, bounds, { alt: entry.name }).addTo(map);
      map.fitBounds(bounds).setMaxBounds(bounds.pad(0.5));
      setView({ map, width, height });
    });
    return () => {
      live = false;
      setCityMap(undefined);
      setView(undefined);
      observer.disconnect();
      map.remove();
      URL.revokeObjectURL(url);
    };
  }, [base.kind === 'image' ? base : base.kind, retry]);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const linked = [...features].flatMap(([key, pin]) => {
    if (pin.type !== 'Point') return [];
    const entity = byId.get(pin.entityId);
    return entity && (!now || C.inRange(pin, now.day, resolve)) ? [{ key, pin, entity }] : [];
  });
  const paths = hiddenLayers.includes('LineString') ? [] : [...features.values()].filter(f =>
    f.type === 'LineString' && (!f.entityId || byId.has(f.entityId)));
  function snap(point:L.LatLng,alt:boolean,pins=false) {
    if (alt || !view || base.kind === 'city') return;
    const {map,width,height} = view;
    let best = 12 / map.getZoomScale(map.getZoom(),0), result:L.LatLng | undefined;
    function consider(x:number,y:number) {
      const d = Math.hypot(point.lng-x,point.lat+y);
      if (d <= best) { best=d; result=L.latLng(-y,x); }
    }
    for (const path of paths) {
      if (path.type !== 'LineString') continue;
      for (let i=1;i<path.coordinates.length;i++) {
        const a=path.coordinates[i-1]!, b=path.coordinates[i]!;
        const x=a[0]*width,y=a[1]*height,dx=b[0]*width-x,dy=b[1]*height-y;
        const t=Math.max(0,Math.min(1,((point.lng-x)*dx+(-point.lat-y)*dy)/(dx*dx+dy*dy || 1)));
        consider(x+t*dx,y+t*dy);
      }
    }
    if (pins && !hiddenLayers.includes('Point')) for (const {pin} of linked)
      consider(pin.coordinates[0]*width,pin.coordinates[1]*height);
    return result;
  }
  const hoverSnap = useEffectEvent((e:L.LeafletMouseEvent) => snap(e.latlng,e.originalEvent.altKey));
  useEffect(() => {
    if (!view || !(placing || cityMode)) return;
    const {map} = view;
    const ring = L.circleMarker([0,0],{className:'snap-ring',radius:8,color:'#08736e',weight:3,fillColor:'#fff',fillOpacity:.65,interactive:false});
    const clear = () => { ring.remove(); };
    const alt = (e:KeyboardEvent) => { if (e.key==='Alt') clear(); };
    const move = (e:L.LeafletMouseEvent) => {
      const p=hoverSnap(e);
      if (p) ring.setLatLng(p).addTo(map);
      else clear();
    };
    window.addEventListener('keydown',alt);
    map.on('mousemove',move).on('mouseout',clear);
    return () => { window.removeEventListener('keydown',alt); map.off('mousemove',move).off('mouseout',clear); clear(); };
  },[view,placing,cityMode]);
  function startCity(coordinates:C.Point,entity?:C.IndexEntry) {
    if (!view || !can()) return;
    const [x,y]=coordinates;
    const site=base.kind === 'terrain' ? siteReader.current?.(x*view.width,y*view.height) : C.defaultSite();
    if (!site) return;
    const spot={coordinates,site:withRoads(site,paths,coordinates,view)};
    placeCity(false);
    if (entity) ctx.run(async () => setSpot({...spot,...await cityPrefill(ctx,entity)}));
    else setSpot(spot);
  }
  const [ready,setReady] = useState(false);
  useEffect(() => {
    const pending = pendingCity.get(world);
    if (!view || (base.kind === 'terrain' && !ready) || pending?.map !== entry.id) return;
    const found=linked.find(p => p.entity.id === pending.entity);
    if (found) {
      pendingCity.delete(world);
      startCity(found.pin.coordinates,found.entity);
    }
  });
  return (
    <section className="atlas">
      {spot && can() && <CityForm {...spot} manual={base.kind === 'image'} close={() => setSpot(undefined)}
        save={async (params,site,_,name,image) => {
          const destination = secret ? gm : doc;
          if (!destination || !can()) throw Error('Pin destination unavailable');
          navigate(await createCity(ctx,destination,spot.coordinates,name,params,site,image,spot.entity));
          setSpot(undefined);
        }} />}
      {cityMap && base.kind === 'city' && <CityLayer pins={hiddenLayers.includes('Point') ? [] : linked} gm={gm} ctx={ctx} doc={doc} base={base} map={cityMap}
        blocked={drawing || placing} onEdit={setEditing} onView={setView} />}
      {view && base.kind === 'terrain' && <TerrainLayer {...{ctx,doc,gm,base,view}} showClaims={!hiddenLayers.includes('Territory')} blocked={drawing || placing || cityMode} siteReader={siteReader} setReady={setReady} onEdit={setEditing} />}
      {view && <MapLayers {...{ snap,ctx, doc, gm, view, features, hiddenLayers, hideLayers, placing: placing || editing || cityMode, setDrawing }} />}
      <div className="row">
        {missing && <button onClick={() => reload(retry + 1)}>Retry missing tiles</button>}
        {can() && gm && <label><input type="checkbox" checked={secret} onChange={e => setSecret(e.target.checked)} /> Secret pin</label>}
        {can() && (
          <select
            aria-label={secret ? 'Place secret pin' : 'Place public pin'}
            disabled={drawing || editing || cityMode}
            value={placing ? target : ''}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">{options.length ? (secret ? 'Place secret pin…' : 'Place public pin…') : 'Create another entity to pin'}</option>
            {options.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        )}
        {can() && base.kind !== 'city' && <button aria-pressed={cityMode} disabled={!view || drawing || editing || placing}
          onClick={() => placeCity(!cityMode)}>{cityMode ? 'Cancel placing city' : 'Place city'}</button>}
        {placing && <span>Click the map to place the pin</span>}
        {can() && now && (
          <label>
            <input type="checkbox" checked={moving} onChange={(e) => setMoving(e.target.checked)} /> Moves from this date
          </label>
        )}
        {view ? (
          <button
            onClick={() =>
              view.map.fitBounds([
                [0, 0],
                [-view.height, view.width],
              ])
            }
          >
            <Icon name="expand" /> Fit map
          </button>
        ) : base.kind === 'city' ? null : (
          <button onClick={() => reload(retry + 1)}>Reload image</button>
        )}
      </div>
      <div
        ref={container}
        className={'map-view' + (base.kind === 'city' ? ' city-view' : '')}
        aria-label={entry.name}
        role="region"
        data-drop={secret ? 'Drop to place a secret pin' : 'Drop to place a pin'}
        {...dropTarget(
          (id, e) => {
            if (!view) return;
            const p=view.map.mouseEventToLatLng(e.nativeEvent);
            pinAt(id,snap(p,e.altKey) ?? p);
          },
          () => !!view && can() && !drawing && !editing,
        )}
      />
      {linked.length > 0 && (
        <details className="pins floating">
          <summary>
            <Icon name="map-pin" /> Pins · {linked.length}
          </summary>
          {linked.map(({ key, pin, entity }) => {
            const type = C.getType(world.index, entity.typeId);
            const source = gm?.getMap('map').has(key) ? gm : doc;
            return (
              <div key={key} className="row">
                {view && !hiddenLayers.includes('Point') && (
                  <Pin create={base.kind !== 'city' && entity.typeId !== C.MAP_TYPE && can() ? () => startCity(pin.coordinates,entity) : undefined} {...view} pin={pin} entity={entity} type={type} ctx={ctx} doc={source} pinKey={key} moving={moving} />
                )}
                <button data-entity={entity.id} draggable data-pin={key} onClick={() => visit(entity.id)}>
                  <Icon name={type?.icon ?? 'book'} />
                  {source === gm && '🔒 '}{entity.name}{!gm && !doc.getMap('map').has(key) && ' · Known to you'}
                </button>
                {can() && (
                  <button
                    aria-label={'Remove pin for ' + entity.name}
                    onClick={() => {
                      if (can()) source.getMap('map').delete(key);
                    }}
                  >
                    <Icon name="trash" /> Remove pin
                  </button>
                )}
              </div>
            );
          })}
        </details>
      )}
    </section>
  );
}

function Pin({
  create,
  map,
  width,
  height,
  pin,
  entity,
  type,
  ctx,
  doc,
  pinKey,
  moving,
}: {
  create:(()=>void)|undefined;
  map: L.Map;
  width: number;
  height: number;
  pin: C.MapPin;
  entity: C.IndexEntry;
  type: C.TypeDef | undefined;
  ctx: Context;
  doc: Doc;
  pinKey: string;
  moving: boolean;
}) {
  const [x, y] = pin.coordinates;
  const [host] = useState(() => document.createElement('button'));
  const markerRef = useRef<L.Marker | null>(null);
  const editable = ctx.can();
  const open = useEffectEvent(() => ctx.run(async () => ctx.visit(await linkedCity(ctx,entity) ?? entity.id)));
  const menu = useEffectEvent((e:MouseEvent) => {
    if (!create) return;
    openMenu(e,[
      {label:'Open page',onSelect:() => ctx.visit(entity.id)},
      {label:'Create city here…',onSelect:create},
      {label:'Remove pin',danger:true,onSelect:() => { if (ctx.can()) doc.getMap('map').delete(pinKey); }},
    ],entity.name);
  });
  const move = useEffectEvent((marker: L.Marker) => {
    const point = marker.getLatLng();
    const data = doc.getMap<C.MapPin>('map');
    const current = data.get(pinKey);
    const coordinates: C.MapPin['coordinates'] = [point.lng / width, -point.lat / height];
    if (ctx.can() && moving && ctx.now && current?.entityId === entity.id) {
      // The old pin keeps this key but ends now, so it unmounts; the new pin gets its own marker.
      try { C.movePinAt(ctx.world.index, doc, pinKey, coordinates, ctx.now); }
      catch { marker.setLatLng([-y * height, x * width]); }
    } else if (ctx.can() && current?.entityId === entity.id && C.isMapPin({ ...current, coordinates })) {
      data.set(pinKey, { ...current, coordinates });
    } else {
      marker.setLatLng([-y * height, x * width]);
    }
  });
  useLayoutEffect(() => {
    let dragged = false;
    host.dataset.entity = entity.id;
    host.dataset.pin = pinKey;
    host.setAttribute('aria-label', 'Open ' + entity.name);
    host.style.backgroundColor = type?.color ?? '';
    const icon = L.divIcon({ className: 'atlas-pin', html: host, iconSize: [40, 40], iconAnchor: [20, 48] });
    const marker = L.marker([-y * height, x * width], {
      icon,
      title: entity.name,
      keyboard: false,
      draggable: editable,
    }).addTo(map);
    markerRef.current = marker;
    host.onpointerdown = () => {
      dragged = false;
    };
    marker.on('dragend', () => {
      dragged = true;
      move(marker);
    });
    host.oncontextmenu = menu;
    host.onclick = (e) => {
      e.stopPropagation();
      if (!e.detail || !dragged) open();
    };
    return () => {
      markerRef.current = null;
      marker.remove();
      host.oncontextmenu = null;
      host.onclick = null;
      host.onpointerdown = null;
    };
  }, [map, editable, entity.name, entity.id, pinKey, type?.color, host]);
  useLayoutEffect(() => {
    const marker = markerRef.current;
    const point = L.latLng(-y * height, x * width);
    if (marker && !marker.getLatLng().equals(point)) marker.setLatLng(point);
  }, [x, y, width, height]);
  const fields =
    type?.fields
      .filter((f) => f.kind === 'image' && !f.gmOnly)
      .map((f) => f.id)
      .join(',') ?? '';
  return createPortal(
    <PinImage
      key={entity.id + ':' + fields}
      fields={fields}
      ctx={ctx}
      entity={entity}
      icon={type?.icon ?? 'book'}
    />,
    host,
  );
}

function PinImage({
  ctx,
  entity,
  fields,
  icon,
}: {
  ctx: Context;
  entity: C.IndexEntry;
  fields: string;
  icon: string;
}) {
  const { world, now } = ctx;
  const [images, setImages] = useState<unknown[]>([]);
  useEffect(() => {
    if (!fields && entity.typeId !== C.MAP_TYPE) return;
    const name = 'entity/' + entity.id;
    let version = 0;
    async function refresh() {
      const request = ++version;
      const snapshot = new Doc();
      try {
        if (!C.manager(ctx.audience) && !C.getEntry(world.index,entity.id)) {
          setImages([]);
          return;
        }
        await world.loadReplica(name, snapshot);
        if (request !== version) return;
        const base = snapshot.getMap('map').get('base');
        const values = snapshot.getMap('fields');
        setImages(
          entity.typeId === C.MAP_TYPE && C.isMapBase(base) && base.kind === 'image'
            ? [base.hash]
            : fields.split(',').map((id) => values.get(id)),
        );
      } catch {
        if (request === version) setImages([]);
      } finally {
        snapshot.destroy();
      }
    }
    const off = world.onReplicaChange((key) => {
      if (key === name) void refresh();
    });
    void refresh();
    return () => {
      version++;
      off();
    };
  }, [world, entity.id, entity.typeId, fields]);

  // Resolve the viewing date in memory. Only a different visible image needs a new blob.
  const resolve = C.resolver(ctx.view.index);
  const visible = images.map((value) => (now ? C.valueAt(value, now.day, resolve) : value));
  const isHash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const hash = visible.find(isHash) ?? visible.filter(Array.isArray).flat().find(isHash);
  const [asset, setAsset] = useState<{ hash: string; url: string }>();
  useEffect(() => {
    if (!hash) return;
    let live = true;
    let url = '';
    setAsset(undefined);
    async function load(key: string) {
      try {
        const bytes = await world.readAsset(key);
        if (!live || url) return;
        url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
        setAsset({ hash: key, url });
      } catch {
        // The entity can arrive before its asset. Retry when sync stores an image.
      }
    }
    const off = world.onReplicaChange((name) => {
      if (name === 'assets' && !url) void load(hash);
    });
    void load(hash);
    return () => {
      live = false;
      off();
      URL.revokeObjectURL(url);
    };
  }, [world, hash]);
  return asset && asset.hash === hash ? (
    <img draggable={false} src={asset.url} alt="" onError={() => setAsset(undefined)} />
  ) : (
    <Icon name={icon} />
  );
}
