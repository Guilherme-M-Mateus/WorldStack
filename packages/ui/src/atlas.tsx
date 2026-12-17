import { Generate, TerrainLayer } from './terrain.js';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as C from '@worldstack/core';
import { addTiles, makeTiles } from './map-tiles.js';
import { MapLayers } from './map-layers.js';
import { Icon } from './icon.js';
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
    // Folding strokes into a new height asset must preserve the viewport and current brush.
    const key = base.kind === 'terrain' ? props.entry.id + ':' + base.width : base.hash;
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
  const { hash, tiles } = base;
  const [secret, setSecret] = useState(false);
  const [editing, setEditing] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [missing, setMissing] = useState(false);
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
  const place = useEffectEvent(({ latlng }: L.LeafletMouseEvent) => {
    if (!placing || !view || !can()) return;
    const pin: C.MapPin = {
      type: 'Point',
      entityId: target,
      coordinates: [latlng.lng / view.width, -latlng.lat / view.height],
    };
    if (moving && now) pin.from = now;
    if (!C.isMapPin(pin)) return;
    const destination = secret ? gm : doc;
    if (destination) destination.getMap('map').set('pin:' + C.newId(), pin);
    select('');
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
    ctx.run(async () => {
      setMissing(false);
      if (base.kind === 'terrain') {
        const width = base.width, height = width / 2;
        const bounds = L.latLngBounds([0, 0], [-height, width]);
        map.fitBounds(bounds).setMaxBounds(bounds.pad(0.5));
        setView({ map, width, height });
        return;
      }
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
      setView(undefined);
      observer.disconnect();
      map.remove();
      URL.revokeObjectURL(url);
    };
  }, [base.kind === 'image' ? base : base.width, retry]);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const linked = [...features].flatMap(([key, pin]) => {
    if (pin.type !== 'Point') return [];
    const entity = byId.get(pin.entityId);
    return entity && (!now || C.inRange(pin, now.day, resolve)) ? [{ key, pin, entity }] : [];
  });
  return (
    <section className="atlas">
      {view && base.kind === 'terrain' && <TerrainLayer {...{ctx,doc,base,view}} blocked={drawing || placing} onEdit={setEditing} />}
      {view && <MapLayers {...{ ctx, doc, gm, view, features, placing: placing || editing, setDrawing }} />}
      <div className="row">
        {missing && <button onClick={() => reload(retry + 1)}>Retry missing tiles</button>}
        {can() && gm && <label><input type="checkbox" checked={secret} onChange={e => setSecret(e.target.checked)} /> Secret pin</label>}
        {can() && (
          <select
            aria-label={secret ? 'Place secret pin' : 'Place public pin'}
            disabled={drawing || editing}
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
        ) : (
          <button onClick={() => reload(retry + 1)}>Reload image</button>
        )}
      </div>
      <div
        ref={container}
        className={'map-view' + (placing || drawing ? ' placing' : '')}
        aria-label={entry.name}
        role="region"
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
                {view && (
                  <Pin {...view} pin={pin} entity={entity} type={type} ctx={ctx} doc={source} pinKey={key} moving={moving} />
                )}
                <button data-entity={entity.id} data-pin={key} onClick={() => visit(entity.id)}>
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
  const open = useEffectEvent(() => ctx.visit(entity.id));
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
    host.onclick = (e) => {
      e.stopPropagation();
      if (!e.detail || !dragged) open();
    };
    return () => {
      markerRef.current = null;
      marker.remove();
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
