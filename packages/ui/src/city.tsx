import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as L from 'leaflet';
import * as C from '@worldstack/core';
import { openMenu } from './menu.js';
import { H,W } from '@worldstack/core/geo';
import { tableView } from '@worldstack/storage';
import type { Doc } from 'yjs';
import type { Context } from './workspace.js';
import { CityForm, choice } from './city-form.js';
import parchment from './world-art/parchment.webp?inline';
import './city.css';

const seed = () => Math.floor(Math.random()*2147483648);
const locationType = (ctx: Context) => C.listTypes(ctx.world.index).find(t => t.name === 'Location');
function pin(doc: Doc, entityId: string, coordinates: C.Point) {
  const value = { type:'Point', entityId, coordinates };
  if (!C.isMapPin(value)) throw Error('Pin outside map');
  doc.getMap('map').set('pin:'+C.newId(),value);
}
async function location(ctx: Context, type: C.TypeDef, name: string, index: Doc, values: Record<string,unknown>) {
  if (!ctx.can()) throw Error('Cannot create a Location');
  const doc = await ctx.world.createTableEntity(type.id,name);
  doc.transact(() => {
    for (const f of type.fields) {
      if (!f.gmOnly && Object.hasOwn(values,f.label) && f.kind === (f.label === 'Population' ? 'number' : 'link'))
        C.setField(index,doc,f.id,values[f.label]);
    }
  });
  return C.entityMeta(doc).id;
}
function field(ctx:Context, entity:C.IndexEntry, label:string) {
  return C.getType(ctx.world.index,entity.typeId)?.fields.find(f => f.label === label && !f.gmOnly);
}
export async function linkedCity(ctx:Context, entity:C.IndexEntry) {
  const maps = field(ctx,entity,'Maps');
  if (!maps) return;
  const ids = (await ctx.view.projected(entity.id)).getMap('fields').get(maps.id);
  if (Array.isArray(ids)) for (const id of ids) {
    if (!ctx.entries.some(e => e.id === id && e.typeId === C.MAP_TYPE)) continue;
    const base = (await ctx.view.doc(id,true)).getMap('map').get('base');
    if (C.isMapBase(base) && base.kind === 'city') return String(id);
  }
}
export async function cityPrefill(ctx:Context, entity:C.IndexEntry) {
  const f = field(ctx,entity,'Population');
  const population = f && (await ctx.view.projected(entity.id)).getMap('fields').get(f.id);
  const missing = ['Population','Maps'].filter(label => !field(ctx,entity,label));
  const type = C.getType(ctx.world.index,entity.typeId);
  const notice = missing.length ? 'Creating this city adds '+missing.join(' and ')+' to the '+type?.name+' type.' : '';
  return {entity,notice,initialName:entity.name,...(typeof population === 'number' && {population})};
}
async function worldPin(ctx:Context, ids:string[]) {
  for (const e of ctx.entries) {
    if (e.typeId !== C.MAP_TYPE || ids.includes(e.id)) continue;
    const doc = await ctx.view.projected(e.id);
    const base = doc.getMap('map').get('base');
    if (!C.isMapBase(base) || base.kind === 'city') continue;
    const features = [...C.mapFeatures(doc).values()];
    for (const f of features) if (f.type === 'Point' && ids.includes(f.entityId) &&
      (!ctx.now || C.inRange(f,ctx.now.day,C.resolver(ctx.view.index))))
      return {id:e.id,doc,base,features,coordinates:f.coordinates};
  }
}
export const pendingCity = new WeakMap<Context['world'],{map:string;entity:string}>();
export function CreateCityButton({ctx,entry}:{ctx:Context;entry:C.IndexEntry}) {
  const [target,set] = useState<string>();
  useEffect(() => {
    let live = true;
    ctx.run(async () => {
      const id = await linkedCity(ctx,entry) ? undefined : (await worldPin(ctx,[entry.id]))?.id ?? '';
      if (live) set(id);
    });
    return () => { live = false; };
  },[entry.id,ctx.revision,ctx.now?.day]);
  if (target === undefined) return null;
  return <button disabled={!target} title={target ? 'Create city at the existing pin' : 'Place this Location on a world map first'}
    onClick={() => { pendingCity.set(ctx.world,{map:target,entity:entry.id}); ctx.visit(target); }}>
    {target ? 'Create city' : 'Place on a map first'}</button>;
}
export function withRoads(site:C.Site,features:C.MapFeature[],[x,y]:C.Point,{width,height}:{width:number;height:number}) {
  const roads = C.roadsAt(features.filter(f => f.type === 'LineString'),x,y,width,height,width*.015);
  return {...site,roads:roads ?? []};
}
async function cityRegion(ctx:Context,id:string) {
  for (const e of ctx.entries) {
    const maps = field(ctx,e,'Maps');
    if (!maps) continue;
    const ids = (await ctx.view.projected(e.id)).getMap('fields').get(maps.id);
    if (Array.isArray(ids) && ids.includes(id)) return e;
  }
}
async function reread(ctx:Context,id:string,previous:C.Site) {
  const region = await cityRegion(ctx,id);
  const match = await worldPin(ctx,region ? [id,region.id] : [id]);
  if (!match) throw Error('No world map pin found for this city.');
  const {base,features,coordinates,doc} = match;
  if (base.kind === 'image') {
    if (base.tiles) return withRoads(previous,features,coordinates,base.tiles);
    const image = await createImageBitmap(new Blob([new Uint8Array(await ctx.world.readAsset(base.hash))]));
    try { return withRoads(previous,features,coordinates,image); } finally { image.close(); }
  }
  const bytes = await ctx.world.readAsset(base.hash);
  const data = doc.getMap('map'), climate = data.get('climate'), plane = data.get('plane');
  return new Promise<C.Site>((resolve,reject) => {
    const worker = new Worker(new URL('./terrain.worker.ts',import.meta.url),{type:'module'});
    worker.onerror = e => { worker.terminate(); reject(Error(e.message)); };
    worker.onmessage = ({data}) => {
      worker.terminate();
      if (data.error) return reject(Error(data.error));
      try {
        resolve(withRoads(C.siteAt(data.world,coordinates[0]*W,coordinates[1]*H),features,coordinates,{width:W,height:H}));
      } catch (e) { reject(e); }
    };
    worker.postMessage({params:base,bytes,edits:doc.getArray('strokes').toArray().filter(C.isEdit),
      climate:C.isClimate(climate)?climate:C.defaultClimate,plane:C.isPlane(plane)?plane:C.defaultPlane});
  });
}
export async function createCity(ctx: Context, parent: Doc, coordinates: C.Point, name: string, params: C.CityParams, site: C.Site, image: boolean, existing?:C.IndexEntry) {
  const {world} = ctx;
  C.ensureMapType(world.index);
  const owner = existing && await world.entity(existing.id);
  const maps = existing && field(ctx,existing,'Maps'), pop = existing && field(ctx,existing,'Population');
  const current = maps && owner?.getMap('fields').get(maps.id);
  const restricted = existing && C.getType(world.index,existing.typeId)?.fields.some(f =>
    f.gmOnly && (f.label==='Maps' || f.label==='Population'));
  if (restricted || (maps?.options.allowedTypes?.length && !maps.options.allowedTypes.includes(C.MAP_TYPE)) ||
      (maps && (maps.kind !== 'link' || (current != null && (!Array.isArray(current) || (!maps.options.many && current.length))))) ||
      (pop && (pop.kind !== 'number' || C.isTimeline(owner?.getMap('fields').get(pop.id)))))
    throw Error('Check the existing Maps and Population fields before creating a city.');
  if (!ctx.can()) throw Error('Cannot create city');
  const doc = await world.createTableEntity(C.MAP_TYPE,name);
  const id = C.entityMeta(doc).id, data = doc.getMap('map');
  if (!image) doc.transact(() => {
    data.set('base',{kind:'city',version:1,seed:seed()});
    data.set('city',params);
    data.set('site',site);
    data.set('settings',{pixels:1,unit:'m',grid:'none',size:1,x:0,y:0} satisfies C.MapSettings);
  });
  if (existing && owner) {
    const link = maps ?? C.addField(world.index,existing.typeId,{label:'Maps',kind:'link',options:{many:true,allowedTypes:[C.MAP_TYPE]}});
    const number = pop ?? C.addField(world.index,existing.typeId,{label:'Population',kind:'number'});
    const {index} = await tableView(world,ctx.audience);
    const previous = owner.getMap('fields').get(link.id);
    owner.transact(() => {
      C.setField(index,owner,link.id,[...(Array.isArray(previous) ? previous : []),id]);
      C.setField(index,owner,number.id,params.population);
    });
    return id;
  }
  const type = locationType(ctx);
  if (type) await location(ctx,type,name,(await tableView(world,ctx.audience)).index,{Population:params.population,Maps:[id]});
  pin(parent,id,coordinates);
  return id;
}

type BuildingEdit = Extract<C.CityEdit,{op:'building'}>;
function footprint({polygon}: C.Building) {
  let area = 0, x = 0, y = 0, a = polygon.at(-1)!;
  for (const b of polygon) {
    const cross = a[0]*b[1]-a[1]*b[0];
    area += cross;
    x += (a[0]+b[0])*cross;
    y += (a[1]+b[1])*cross;
    a = b;
  }
  return { area:Math.abs(area)/2, at:area ? [x/(3*area),y/(3*area)] as C.Point : a };
}
function append(ctx: Context, doc: Doc, edits: C.CityEdit[], automatic = false) {
  const log = doc.getArray<C.CityEdit>('strokes');
  if (!ctx.can() || log.length + edits.length > C.cityEditLimit || !edits.every(C.isCityEdit))
    throw Error('Invalid city edit or edit limit reached');
  doc.transact(() => {
    if (automatic) doc.getMap('map').set('notables',true);
    if (edits.length) log.push(edits);
  });
}
async function promote(ctx: Context, doc: Doc, size: number, edits: BuildingEdit[], automatic = false) {
  const type = locationType(ctx);
  if (!type) return;
  if (automatic && doc.getMap('map').get('notables') === true) return;
  append(ctx,doc,edits,automatic);
  if (!edits.length) return;
  const view = await tableView(ctx.world,ctx.audience,ctx.now?.day,e => e.typeId === type.id);
  const [region] = await view.backlinks(C.entityMeta(doc).id);
  for (const {name,at} of edits) {
    const id = await location(ctx,type,name!,view.index,region ? {Region:[region]} : {});
    pin(doc,id,[at[0]/size,at[1]/size]);
  }
}

type Result = {city:C.City; layers:C.CityLayers};
type Props = {
  pins:{pin:C.MapPin;entity:C.IndexEntry}[];gm:Doc|undefined;
  ctx:Context; doc:Doc; base:C.CityBase; map:L.Map; blocked:boolean;
  onEdit:(active:boolean) => void; onView:(view:{map:L.Map;width:number;height:number}) => void;
};
export function CityLayer(props: Props) {
  const {ctx,doc,map,base,onView} = props;
  const data = doc.getMap('map'), log = doc.getArray<C.CityEdit>('strokes');
  const params = data.get('city'), site = data.get('site');
  const [revision, refresh] = useState(0), [result, show] = useState<Result>();
  const [status, report] = useState('Generating city…'), [editing, edit] = useState(false);
  useEffect(() => {
    const changed = () => { report('Generating city…'); refresh(n => n+1); };
    log.observe(changed);
    return () => log.unobserve(changed);
  },[log]);
  useEffect(() => {
    if (!C.isCityParams(params) || !C.isSite(site)) { report('Invalid city data'); return; }
    report('Generating city…');
    const job = new Worker(new URL('./city.worker.ts',import.meta.url),{type:'module'});
    job.onerror = e => report(e.message || 'City unavailable');
    job.onmessage = ({data}) => {
      job.terminate();
      if (data.error) return report(data.error);
      show(data);
      report('');
    };
    job.postMessage({seed:base.seed,params,site,edits:log.toArray().filter(C.isCityEdit)});
    return () => job.terminate();
  },[params,site,base.seed,revision]);
  const size = result?.city.size;
  useEffect(() => {
    if (!size) return;
    const bounds = L.latLngBounds([0,0],[-size,size]);
    map.fitBounds(bounds).setMaxBounds(bounds.pad(.5));
    onView({map,width:size,height:size});
  },[map,size,onView]);
  const can = ctx.can();
  useEffect(() => {
    if (!can || !result || status || data.get('notables') === true || !C.isCityParams(params)) return;
    const names = C.buildingNames(base.seed,params.era,new Set(ctx.entries.map(e => e.name)));
    const edits = result.city.buildings.filter(b => C.kindOf(b.kind)?.notable)
      .map(b => ({...footprint(b),kind:b.kind})).sort((a,b) => b.area-a.area).slice(0,params.notables)
      .map(({kind,at}):BuildingEdit => ({op:'building',at,kind,name:names(kind)}));
    ctx.run(() => promote(ctx,doc,result.city.size,edits,true));
  },[can,result,status]);
  return <>
    {result && <Tools {...props} {...result} status={status} edit={() => edit(true)} />}
    {!result && <output className="floating terrain-info city-info">{status}</output>}
    {editing && can && C.isCityParams(params) && C.isSite(site) &&
      <CityForm reread={() => reread(ctx,C.entityMeta(doc).id,site)} params={params} site={site} close={() => edit(false)} save={async (p,s,reseed) => {
        if (!ctx.can()) return;
        doc.transact(() => {
          data.set('city',p);
          if (site !== s) data.set('site',s);
          if (reseed) data.set('base',{...base,seed:seed()});
        });
        edit(false);
      }} />}
  </>;
}

const defs = C.cityTextureDefs((() => {
  const inline = import.meta.glob('./city-art/*.webp', { query: '?inline', import: 'default', eager: true }) as Record<string, string>;
  return (name: string) => inline[`./city-art/${name}.webp`]!;
})());

function imageUrl({city,layers}: Result, natural: boolean, districts: boolean, wealth: boolean) {
  const s = city.size;
  const tint = wealth ? city.wards.map(w =>
    '<polygon points="'+w.polygon.join(' ')+'" fill="hsl('+Math.round(125*w.wealth)+' 65% 45%)" opacity=".55"/>').join('') : '';
  const body = Object.entries(layers).map(([k,v]) => k === 'wards' ? v+tint : v).join('');
  const paper = natural ? '' : '<image href="'+parchment+'" width="'+s+'" height="'+s+'" opacity=".65" preserveAspectRatio="none"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="${natural?'natural':''} ${districts?'show-wards':''}" viewBox="0 0 ${s} ${s}" width="${s}" height="${s}"><style>${C.cityCss}</style>${defs}${body}${paper}</svg>`;
  return URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
}

function surface(city:C.City) {
  const context = document.createElement('canvas').getContext('2d')!;
  const path = (points:C.Point[]) => new Path2D('M'+points.join(' '));
  const water = city.water.map(path);
  const streets = city.streets.map(s => ({...s,path:path(s.points)}));
  return (x:number,y:number) => {
    const wall = C.nearestWallPoint(city,x,y);
    if (wall && Math.hypot(wall[0]-x,wall[1]-y)<4) return 'Wall';
    if (water.some(p => context.isPointInPath(p,x,y))) return 'Water';
    for (const s of streets) {
      context.lineWidth = s.width;
      if (context.isPointInStroke(s.path,x,y)) return s.kind;
    }
    return '';
  };
}
const tools = ['Explore','Select','Rezone','Add building','Remove','Road','Wall','Add tower','Add gate','Remove feature'];
const kinds = C.catalog.map(b => b.key);
const latLng = ([x,y]:C.Point): L.LatLngTuple => [-y,x];
function Tools({ctx,doc,gm,pins,city,layers,map,base,status,blocked,onEdit,edit}: Props & Result & {status:string;edit:()=>void}) {
  const [style, paint] = useState('Atlas'), [districts, tint] = useState(false), [wealth, shade] = useState(false);
  const [tool, choose] = useState('Explore'), [kind, build] = useState('house'), [ward, zone] = useState<C.WardKind>('market');
  const [width, resize] = useState(6), [points, draw] = useState<C.Point[]>([]);
  const [info, inspect] = useState(''), [selected, select] = useState<C.Building>();
  const [overlay] = useState(() => L.layerGroup());
  useEffect(() => { select(undefined); act(undefined); createdId(''); overlay.clearLayers(); inspect(''); },[city,overlay]);
  const ground = useMemo(() => surface(city),[city]);
  const can = ctx.can(), active = can && !blocked && tool !== 'Explore';
  const polygon = ['Remove','Wall'].includes(tool), tracing = polygon || tool === 'Road';
  const era = city.era ?? 'medieval', size = city.size;
  const [query,search] = useState('');
  const [action,act] = useState<'Promote'|'Rename'|'Change kind'|'Open'>();
  const [created,createdId] = useState('');
  const promoted = useMemo(() => {
    const matches = new Map<C.Building,C.IndexEntry>();
    for (const {pin,entity} of pins) {
      const [x,y]=pin.coordinates;
      const b=C.buildingAt(city,x*size,y*size);
      if (b) matches.set(b,entity);
    }
    return matches;
  },[city,pins]);
  const notable = useMemo(() => city.buildings.filter(b => b.name || C.kindOf(b.kind)?.notable || promoted.has(b)),[city,promoted]);
  useEffect(() => {
    const markers=L.layerGroup().addTo(map);
    for (const b of promoted.keys()) L.circleMarker(latLng(footprint(b).at),{
      radius:3,weight:1,color:'#fff5dc',fillColor:'#23636b',fillOpacity:1,interactive:false,
    }).addTo(markers);
    return () => { markers.remove(); };
  },[map,promoted]);
  function showCard(b:C.Building,next:typeof action) {
    select(b);
    act(next);
  }
  const buildingMenu = useEffectEvent((e:L.LeafletMouseEvent) => {
    if (blocked || status || tracing || !can) return;
    const b=C.buildingAt(city,e.latlng.lng,-e.latlng.lat);
    if (!b) return;
    const entity=promoted.get(b);
    const promote = () => showCard(b,'Promote');
    if (e.type === 'dblclick') { if (entity) ctx.visit(entity.id); else promote(); return; }
    openMenu(e.originalEvent,[
      entity && {label:'Open '+entity.name,onSelect:()=>ctx.visit(entity.id)},
        {label:'Promote to entity…',onSelect:promote},
      {label:'Rename…',onSelect:()=>showCard(b,'Rename')},
      {label:'Change kind…',onSelect:()=>showCard(b,'Change kind')},
      {label:'Remove building',danger:true,onSelect:()=>save({op:'remove',polygon:b.polygon})},
    ],entity?.name ?? C.cityName(city,b));
  });
  const count = doc.getArray('strokes').length;
  useEffect(() => {
    const url = imageUrl({city,layers},style === 'Natural',districts,wealth);
    const image = L.imageOverlay(url,[[0,0],[-size,size]],{className:'city-image'}).addTo(map).bringToBack();
    return () => { image.remove(); URL.revokeObjectURL(url); };
  },[map,city,layers,style,districts,wealth]);
  function reset(next = 'Explore') {
    act(undefined); createdId(''); choose(next); draw([]); select(undefined); overlay.clearLayers();
  }
  function save(op:C.CityEdit) {
    ctx.run(() => append(ctx,doc,[op]));
    reset(tool);
  }
  const hover = useEffectEvent(({latlng}:L.LeafletMouseEvent) => {
    const x = latlng.lng, y = -latlng.lat;
    const b = C.buildingAt(city,x,y), w = C.wardAt(city,x,y);
    inspect([...(b ? [b.name,C.kindName(b.kind,era),b.material,b.storeys === 1 ? '1 storey' : b.storeys+' storeys',b.class,C.kindOf(b.kind)?.goods?.join(', ')] : [ground(x,y)]),
      w && w.kind+' ward · wealth '+Math.round(w.wealth*100)+'%',b && (promoted.has(b) ? 'promoted: '+promoted.get(b)!.name : can && 'right-click for options')].filter(Boolean).join(' · '));
    overlay.clearLayers();
    const outline = tool === 'Rezone' ? w : b ?? w;
    const options = {interactive:false,color:'#8b3520',weight:2};
    if (outline) L.polygon(outline.polygon.map(latLng),options).addTo(overlay);
    if (points.length) L.polyline([...points.map(latLng),latlng],options).addTo(overlay);
  });
  const click = useEffectEvent(({latlng,originalEvent}:L.LeafletMouseEvent) => {
    if (!active || status || originalEvent.detail > 1) return;
    const at:C.Point = [latlng.lng,-latlng.lat];
    if (at.some(n => n<0 || n>size)) return;
    if (tracing) { if (points.length < 512) draw([...points,at]); return; }
    if (tool === 'Select') select(C.buildingAt(city,...at));
    if (tool === 'Rezone' && C.wardAt(city,...at)) save({op:'ward',at,kind:ward});
    if (tool === 'Add tower') save({op:'tower',at});
    if (tool === 'Add gate') save({op:'gate',at});
    if (tool === 'Remove feature') save({op:'remove feature',at});
  });
  const finish = useEffectEvent(() => {
    if (!active || !tracing || points.length < (polygon ? 3 : 2)) return;
    if (tool === 'Road') save({op:'road',points,width});
    if (tool === 'Wall') save({op:'wall',points});
    if (tool === 'Remove') save({op:'remove',polygon:points});
  });
  const add = useEffectEvent((a:C.Point,b:C.Point) => {
    if (!status && a[0] !== b[0] && a[1] !== b[1])
      save({op:'add',kind,polygon:[a,[b[0],a[1]],b,[a[0],b[1]]]});
  });
  useLayoutEffect(() => {
    if (!active || tool !== 'Add building' || status) return;
    const node = map.getContainer();
    let drag: {id:number; start:C.Point; box:L.Rectangle} | undefined;
    function point(e:PointerEvent):C.Point {
      const p = map.mouseEventToLatLng(e);
      return [Math.max(0,Math.min(size,p.lng)),Math.max(0,Math.min(size,-p.lat))];
    }
    function start(e:PointerEvent) {
      if (drag || e.button !== 0 || (e.target as Element).closest('.leaflet-control')) return;
      const a = point(e);
      node.setPointerCapture(e.pointerId);
      drag = {id:e.pointerId,start:a,box:L.rectangle([latLng(a),latLng(a)],{interactive:false,color:'#8b3520'}).addTo(map)};
    }
    function move(e:PointerEvent) {
      if (drag?.id === e.pointerId) drag.box.setBounds(L.latLngBounds(latLng(drag.start),latLng(point(e))));
    }
    function end(e:PointerEvent) {
      if (drag?.id !== e.pointerId) return;
      drag.box.remove();
      if (e.type === 'pointerup') add(drag.start,point(e));
      drag = undefined;
    }
    map.dragging.disable();
    node.addEventListener('pointerdown',start);
    node.addEventListener('pointermove',move);
    node.addEventListener('pointerup',end);
    node.addEventListener('lostpointercapture',end);
    return () => {
      drag?.box.remove();
      node.removeEventListener('pointerdown',start);
      node.removeEventListener('pointermove',move);
      node.removeEventListener('pointerup',end);
      node.removeEventListener('lostpointercapture',end);
      map.dragging.enable();
    };
  },[active,tool,status,map,size]);
  useEffect(() => {
    onEdit(active);
    if (can) map.doubleClickZoom.disable();
    const escape = (e:KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) reset(); };
    const leave = () => { overlay.clearLayers(); inspect(''); };
    overlay.addTo(map);
    window.addEventListener('keydown',escape);
    map.on('contextmenu',buildingMenu).on('dblclick',buildingMenu);
    map.on('mousemove',hover).on('mouseout',leave).on('click',click).on('dblclick',finish);
    return () => {
      window.removeEventListener('keydown',escape);
      map.off('contextmenu',buildingMenu).off('dblclick',buildingMenu);
      map.off('mousemove',hover).off('mouseout',leave).off('click',click).off('dblclick',finish);
      overlay.remove();
      if (can) map.doubleClickZoom.enable();
      onEdit(false);
    };
  },[map,active,tracing,onEdit,overlay,can]);
  useEffect(() => {
    if (!selected) return;
    const line = L.polygon(selected.polygon.map(latLng),{interactive:false,color:'#23636b',weight:3}).addTo(map);
    const timer=created ? setTimeout(()=>line.remove(),1800) : undefined;
    return () => { clearTimeout(timer); line.remove(); };
  },[map,selected,created]);
  return <>
    <output className="floating terrain-info city-info" aria-busy={!!status}>{status || info || 'Hover to inspect city'}</output>
    <details className="floating atlas-layers terrain-tools city-tools" onToggle={e => { if (!e.currentTarget.open) reset(); }}>
      <summary>City · {style}</summary>
      <small>Seed {base.seed} · {count} {count === 1 ? 'edit' : 'edits'} · {city.stats.skipped} skipped</small>
      {choice('Style',style,['Atlas','Natural'],paint)}
      <label>Districts<input type="checkbox" checked={districts} onChange={e => tint(e.target.checked)} /></label>
      <label>Wealth<input type="checkbox" checked={wealth} onChange={e => shade(e.target.checked)} /></label>
      {can && <><button onClick={() => {reset(); edit();}}>City data</button>
        {!blocked && choice('Tool',tool,tools,reset)}
        {tool === 'Rezone' && choice('Ward',ward,C.wardKinds,zone)}
        {tool === 'Add building' && choice('Kind',kind,kinds,build,k => C.kindName(k,era))}
        {tool === 'Road' && <label>Width (m)<input type="number" min={1} max={40} value={width} onChange={e => resize(+e.target.value)} /></label>}
        {tool === 'Wall' && <button onClick={() => save({op:'wall',points:'none'})}>None</button>}
        {tool === 'Add building' && <p>Drag a rectangle for the footprint. Esc cancels.</p>}
        {tracing && <p>Click {polygon?'around the outline':'along the road'}. Double-click to finish. Esc cancels.</p>}
        {selected && !action && <BuildingCard key={selected.id} b={selected} era={era} save={save}
          entity={promoted.get(selected)} promote={() => { const entity=promoted.get(selected); if (entity) ctx.visit(entity.id); else showCard(selected,'Promote'); }} />}
      </>}
      <section className="building-list">
        <h3>Buildings</h3>
        <input type="search" aria-label="Search buildings" placeholder="Search buildings" value={query} onChange={e=>search(e.target.value)}/>
        {notable.map(b=>{
          const entity=promoted.get(b), name=entity?.name ?? C.cityName(city,b), kind=C.kindName(b.kind,era);
          if (!(name+' '+kind).toLowerCase().includes(query.toLowerCase())) return null;
          return <button key={b.id} aria-pressed={selected===b} onClick={()=>{
            reset(can?'Select':'Explore'); select(b);
            map.setView(latLng(footprint(b).at),Math.max(map.getZoom(),2));
          }}>{entity && '◆ '}{name}{name!==kind && <span>{kind}</span>}</button>;
        })}
      </section>
    </details>
    {selected && action && can && <BuildingDialog {...{ctx,doc,gm,city,map,action,save}} b={selected}
      close={()=>reset()} done={id=>{createdId(id);act('Open');}}
      open={()=>{ reset(); ctx.visit(created); }} />}
  </>;
}

function BuildingCard({b,era,save,promote,entity}: {entity:C.IndexEntry|undefined;b:C.Building;era:C.CityEra;save:(e:BuildingEdit)=>void;promote:()=>void}) {
  const [kind, change] = useState(b.kind), [material, set] = useState(b.material);
  const [storeys, floors] = useState(b.storeys), [name, rename] = useState(b.name ?? '');
  const op:BuildingEdit = {op:'building',at:footprint(b).at,kind,material,storeys,name:name.trim()};
  return <div className="layer-item">
    {choice('Kind',kind,kinds,change,k => C.kindName(k,era))}
    {choice('Material',material,C.materials,set)}
    <label>Storeys<input type="number" min={1} max={20} value={storeys} onChange={e => floors(+e.target.value)} /></label>
    <label>Name<input maxLength={80} value={name} onChange={e => rename(e.target.value)} /></label>
    <button disabled={!C.isCityEdit(op)} onClick={() => save(op)}>Save building</button>
    <button onClick={promote}>{entity?'Open '+entity.name:'Promote to entity…'}</button>
  </div>;
}

function BuildingDialog({ctx,doc,gm,b,city,map,action,close,save,done,open}:{
  ctx:Context;doc:Doc;gm:Doc|undefined;b:C.Building;city:C.City;map:L.Map;action:string;
  close:()=>void;save:(e:BuildingEdit)=>void;done:(id:string)=>void;open:()=>void;
}) {
  const panel=useRef<HTMLDialogElement>(null);
  const types=C.listTypes(ctx.world.index);
  const [typeId,choose]=useState(locationType(ctx)?.id ?? types[0]!.id);
  const type=types.find(t=>t.id===typeId)!;
  const [region,setRegion]=useState<C.IndexEntry>();
  // Only link by default when the type already has a Region field; adding one changes the world's schema.
  const [link,setLink]=useState<boolean>(), [secret,protect]=useState(false);
  const [busy,wait]=useState(false), [error,report]=useState('');
  const [kind,change]=useState(b.kind);
  const era=city.era ?? 'medieval';
  const [name,rename]=useState(()=>b.name || C.buildingNames(seed(),era,new Set(ctx.entries.map(e=>e.name)))(b.kind));
  const at=footprint(b).at;
  const promote=action==='Promote';
  const field=type.fields.find(f=>f.label==='Region');
  const compatible=region && (!field || (field.kind==='link' && !field.gmOnly && (!field.options.allowedTypes?.length || field.options.allowedTypes.includes(region.typeId))));
  useEffect(()=>{
    if (!promote) return;
    wait(true);
    cityRegion(ctx,C.entityMeta(doc).id).then(setRegion).catch(e=>report(String(e))).finally(()=>wait(false));
  },[promote,doc]);
  useLayoutEffect(()=>{
    const node=panel.current!;
    node.showModal();
    const p=map.latLngToContainerPoint(latLng(at)), rect=map.getContainer().getBoundingClientRect();
    const x=rect.left+p.x, y=rect.top+p.y;
    node.style.left=Math.max(8,Math.min(innerWidth-node.offsetWidth-8,x+node.offsetWidth+20<innerWidth ? x+12 : x-node.offsetWidth-12))+'px';
    node.style.top=Math.max(8,Math.min(innerHeight-node.offsetHeight-8,y-node.offsetHeight/2))+'px';
  },[map,action,region]);
  async function create() {
    if (!ctx.can() || busy || !name.trim()) return;
    wait(true);
    try {
      const target=secret ? gm : doc;
      if (!target) throw Error('Secret pins unavailable');
      const entity=await ctx.world.createTableEntity(typeId,name.trim(),secret?'secret':'public');
      if ((link ?? !!field) && compatible && region) {
        const f=field ?? C.addField(ctx.world.index,typeId,{label:'Region',kind:'link'});
        const index=field ? ctx.view.index : (await tableView(ctx.world,ctx.audience)).index;
        C.setField(index,entity,f.id,[region.id]);
      }
      const id=C.entityMeta(entity).id;
      pin(target,id,[at[0]/city.size,at[1]/city.size]);
      done(id);
    } catch (e) { report(String(e)); }
    finally { wait(false); }
  }
  return <dialog ref={panel} className="city-form building-dialog" onCancel={e=>busy ? e.preventDefault() : close()}>
    {action==='Open' ? <><h3>{name}</h3><div className="row"><button onClick={close}>Close</button><button className="primary" onClick={open}>Open</button></div></> :
    <form onSubmit={e=>{
      e.preventDefault();
      if (promote) void create();
      else save({op:'building',at,...(action==='Rename'?{name:name.trim()}:{kind})});
    }}>
      <h3>{promote?'Promote to entity':action}</h3>
      {action==='Change kind' ? choice('Kind',kind,kinds,change,k=>C.kindName(k,era)) :
        <label>Name<input autoFocus required maxLength={80} value={name} onChange={e=>rename(e.target.value)}/></label>}
      {promote && <>
        {choice('Entity type',typeId,types.map(t=>t.id),id=>{ choose(id); if (id===C.SESSION_TYPE) protect(false); },id=>types.find(t=>t.id===id)!.name)}
        <label>Secret<input type="checkbox" disabled={!gm || typeId===C.SESSION_TYPE} checked={secret} onChange={e=>protect(e.target.checked)}/></label>
        {region && link && !field && <p>This adds a Region field to the {type.name} type.</p>}
        {region && <label>Link to {region.name} as Region{!field && ` (adds a Region field to ${type.name})`}<input type="checkbox" disabled={!compatible} checked={!!compatible && (link ?? !!field)} onChange={e=>setLink(e.target.checked)}/></label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="row"><button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy || !name.trim() || (secret && typeId===C.SESSION_TYPE)}>{promote?'Create':'Save'}</button></div>
    </form>}
  </dialog>;
}
