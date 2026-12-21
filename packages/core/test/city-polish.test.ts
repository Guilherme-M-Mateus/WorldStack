import { expect, test } from 'vitest';
import { cityTextureClasses, defaultParams, defaultSite, generateCity, isSite, renderCity, roadsAt, type Point } from '../src/city/index.js';
import { area, crossing, dist, inside, nearest, overlaps } from '../src/city/geometry.js';

const valley={...defaultSite(),river:{angle:.8,width:70,offset:.12}};
const bearings=[0,140,250].map(deg=>({kind:'road' as const,angle:deg*Math.PI/180}));

test('paths use world scale, both ends of a crossing, endpoint tolerance and circular merging',()=>{
  const at=(...paths:Point[][])=>roadsAt(paths.map(coordinates=>({coordinates})),.5,.5,200,100,6)!;
  expect(at([[0,.5],[1,.5]]).map(r=>r.angle)).toEqual([Math.PI,0]);
  expect(at([[.51,.49],[.6,.7]])[0]!.angle).toBeCloseTo(Math.PI/4);
  expect(at([[.5,.5],[0,.49]],[[0,.51],[.5,.5]])).toHaveLength(1);
  expect(at([[0,.7],[1,.7]],[[.5,.5],[.51,.51]])).toEqual([]);
  const many=at(...Array.from({length:12},(_,i):Point[]=>[[.5,.5],[.5+.2*Math.cos(i*Math.PI/6),.5+.4*Math.sin(i*Math.PI/6)]]));
  expect(many).toHaveLength(8);
  expect(isSite({...defaultSite(),roads:many})).toBe(true);
  for(const roads of [[...many,...bearings],[{angle:NaN,kind:'track'}],[{angle:0,kind:'rail'}]])
    expect(isSite({...defaultSite(),roads})).toBe(false);
});

test('three mapped arms join at the market and leave through gates',()=>{
  const c=generateCity(42,defaultParams(4000),{...defaultSite(),roads:bearings});
  const exits=c.streets.filter(s=>s.kind==='arterial' && s.points.at(-1)!.some(v=>Math.min(v,c.size-v)<.01));
  expect(exits).toHaveLength(3);
  expect(c.wall!.gates).toHaveLength(3);
  for(const {angle} of bearings) {
    const route=exits.find(({points})=>{
      const [x,y]=points.at(-1)!;
      return Math.cos(Math.atan2(y-c.size/2,x-c.size/2)-angle)>Math.cos(Math.PI/12);
    })!;
    expect(inside(route.points[0]!,c.squares![0]!)).toBe(true);
    expect(c.wall!.gates.some(p=>dist(p,nearest(p,route.points))<.01)).toBe(true);
  }
});

test.each(['linear','organic','grid','radial','castrum','terraced'] as const)('%s has a simple outer curtain',layout=>{
  for(const n of [3000,12000,60000]) {
    const c=generateCity(42,{...defaultParams(n),layout,era:n===60000?'industrial':'medieval'},valley);
    const {line}=c.wall!;
    expect(line.length).toBeGreaterThan(3);
    expect(line[0]).toEqual(line.at(-1));
    for(let i=1;i<line.length;i++) {
      const a=line[i-1]!,b=line[i]!;
      expect(dist(a,b)).toBeGreaterThan(0);
      for(let j=i+2;j<line.length;j++) if(i!==1 || j!==line.length-1)
        expect(crossing(a,b,line[j-1]!,line[j]!)).toBeUndefined();
      expect(c.wards.some(w=>w.walled && inside(a,w.polygon) && dist(a,nearest(a,w.polygon,true))>.001)).toBe(false);
    }
  }
});

test.each(['grid','organic'] as const)('%s footprints clear every full-width street',layout=>{
  const c=generateCity(42,{...defaultParams(layout==='grid'?60000:20000),layout,era:layout==='grid'?'industrial':'medieval'},valley);
  const roads=c.streets.map(({points,width})=>{
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),r=width/2;
    return {points,r,l:Math.min(...xs)-r,h:Math.max(...xs)+r,t:Math.min(...ys)-r,b:Math.max(...ys)+r};
  }).sort((a,b)=>a.l-b.l);
  for(const {polygon} of c.buildings) {
    const xs=polygon.map(p=>p[0]),ys=polygon.map(p=>p[1]);
    const l=Math.min(...xs),h=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    for(const s of roads) {
      if(s.l>h) break;
      if(s.h>=l && s.b>=t && s.t<=b && overlaps(polygon,s.points,s.r)) throw Error('street intersects '+JSON.stringify(polygon));
    }
  }
});

test('a deepwater beacon marks the mole and texture faces are closed',()=>{
  const params=defaultParams(40000);
  params.economy.trade=8;
  const c=generateCity(42,params,{...defaultSite(),coast:{angle:.25,offset:.46,kind:'sea'}});
  expect(c.port.lighthouse).toEqual(c.mole!.at(-1));
  const svg=Object.values(renderCity(c)).join('');
  for(const cls of ['pier-wood','quay-stone','paving-cobble','wall-stone','roof-tile','sail']) {
    expect(cityTextureClasses).toContain(cls);
    expect(svg).toMatch(new RegExp('class="[^"]*'+cls+'[^"]*" d="[^"]+Z"'));
  }
});

const trade=defaultParams(30000);
trade.economy.trade=8;
const riverTrade={...defaultSite(),river:{angle:1.2,width:70,offset:0}};
test.each([riverTrade,{...defaultSite(),coast:{angle:.25,offset:.46,kind:'sea' as const}}])('the working waterfront clears the transport network',site=>{
  const c=generateCity(42,trade,site), {port}=c;
  expect(port.quays.length).toBeGreaterThan(0);
  expect(port.piers.length).toBeLessThanOrEqual(c.river?3:6);
  expect(port.ships!.length).toBeGreaterThan(0);
  expect(port.warehouses!.length).toBeGreaterThan(0);
  const sheds=port.warehouses!.map(poly=>[...poly,poly[0]!]);
  const lines=[...sheds,...port.quays,...port.piers,...c.slipways??[],c.mole??[],port.breakwater??[]];
  const roads=[...c.streets,...c.bridges].map(s=>({
    ...s,r:c.bridges.includes(s)?1.5*s.width:s.width/2,
    x:Math.min(...s.points.map(p=>p[0])),X:Math.max(...s.points.map(p=>p[0])),
    y:Math.min(...s.points.map(p=>p[1])),Y:Math.max(...s.points.map(p=>p[1]))
  }));
  for(const line of lines) for(let i=1;i<line.length;i++) {
    const a=line[i-1]!,b=line[i]!;
    for(const s of roads) {
      if(s.x-s.r>Math.max(a[0],b[0])||s.X+s.r<Math.min(a[0],b[0])||
         s.y-s.r>Math.max(a[1],b[1])||s.Y+s.r<Math.min(a[1],b[1])) continue;
      if(overlaps([a,b],s.points,s.r)) throw Error('obstructed waterfront');
    }
  }
  for(const shed of port.warehouses!) {
    const [x,y]=shed[0]!;
    expect(c.buildings.some(b=>Math.abs(b.polygon[0]![0]-x)<80 && Math.abs(b.polygon[0]![1]-y)<80 &&
      overlaps(b.polygon,shed))).toBe(false);
  }
  for(const ship of port.ships!) expect(inside(ship.at,c.water[0]!)).toBe(true);
  if(c.river) for(const p of [...lines.flat(),...port.warehouses!.flat(),...port.ships!.map(s=>s.at)]) {
    const q=nearest(p,c.river),{angle}=riverTrade.river;
    expect((p[1]-q[1])*Math.cos(angle)-(p[0]-q[0])*Math.sin(angle)).toBeLessThan(0);
  }
});

test('wealth buys larger houses and more private open space',()=>{
  const c=generateCity(42,trade,riverTrade);
  function stats(kind:string) {
    const houses=c.buildings.filter(b=>c.wards[b.ward]?.kind===kind);
    const built=houses.reduce((s,b)=>s+area(b.polygon),0);
    return {mean:built/houses.length,coverage:built/c.wards.filter(w=>w.kind===kind).reduce((s,w)=>s+area(w.polygon),0)};
  }
  const rich=stats('rich'),poor=stats('poor');
  expect(rich.mean).toBeGreaterThanOrEqual(2*poor.mean);
  expect(poor.coverage).toBeGreaterThan(rich.coverage);
});

test('a fishing landing has one timber jetty and no masonry quay',()=>{
  const c=generateCity(42,defaultParams(300),riverTrade);
  expect(c.port.quays).toHaveLength(0);
  expect(c.port.piers).toHaveLength(1);
  expect(renderCity(c).port).toContain('sand');
});

test('road bends and material overlays survive rendering without image definitions',()=>{
  const c=generateCity(42,trade,riverTrade);
  expect(c.streets.some(s=>s.kind==='road' && s.points.length>6)).toBe(true);
  const layers=renderCity(c);
  for(const level of ['poor','middle','rich']) expect(layers.green).toContain('ground-'+level);
  for(const tile of ['dirt','cobble','pavers','gravel']) expect(layers.streets).toContain('url(#ctex-'+tile+') none');
  expect(layers.buildings).toMatch(/url\(#ctex-roof-slate[0-7]\) none/);
  expect(layers.buildings).not.toContain('data:image');
});
