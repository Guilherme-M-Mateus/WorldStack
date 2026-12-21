import { expect, test } from 'vitest';
import { buildingAt, cityCss, cityName, defaultParams, defaultSite, generateCity, nearestWallPoint,
  renderCity, wardAt, type Building, type CityEdit, type Point } from '../src/city/index.js';
import { center, dist, inside, nearest, overlaps } from '../src/city/geometry.js';

const river={...defaultSite(),river:{angle:1.2,width:35,offset:.12}};
const town=(n=5000,edits:CityEdit[]=[])=>generateCity(42,defaultParams(n),river,edits);

test('the layout and all fragments are repeatable',()=>{
  const a=town(), b=town();
  expect(JSON.stringify(a.buildings)).toBe(JSON.stringify(b.buildings));
  const layers=renderCity(a,'medieval');
  expect(layers).toEqual(renderCity(b,'medieval'));
  for(const layer of Object.values(layers)) expect(layer.length).toBeGreaterThan(0);
  for(const cls of ['land','water','districts','kerb','deck','roof','ridge','tower','gatehouse','pier','city-label','natural'])
    expect(cityCss).toContain('.'+cls);
});

test('dry, disjoint lots clear the arterial network and support lookup',()=>{
  const c=town(), roads=c.streets.filter(s=>s.kind==='arterial');
  const grid=new Map<number,Building[]>();
  for(const b of c.buildings) {
    const p=center(b.polygon);
    expect(c.water.some(w=>inside(p,w))).toBe(false);
    expect(roads.some(s=>dist(nearest(p,s.points),p)<s.width/2)).toBe(false);
    expect(buildingAt(c,...p)).toBe(b);
    expect(wardAt(c,...p)).toBe(c.wards[b.ward]);
    const xs=b.polygon.map(p=>Math.floor(p[0]/25)), ys=b.polygon.map(p=>Math.floor(p[1]/25));
    for(let i=Math.min(...xs);i<=Math.max(...xs);i++) for(let j=Math.min(...ys);j<=Math.max(...ys);j++) {
      const k=i+j*1000, list=grid.get(k)??[];
      if(b.id%3===0) expect(list.some(q=>overlaps(q.polygon,b.polygon))).toBe(false);
      list.push(b); grid.set(k,list);
    }
  }
});

test.each([2000,20000])('housing and catalog coverage for %i people',n=>{
  const c=town(n);
  expect(Math.abs(c.stats.placed.house!/c.plan.households-1)).toBeLessThan(.15);
  if(n===20000) expect(Object.keys(c.plan.counts).filter(k=>c.plan.counts[k]!>0 && !c.stats.placed[k])).toEqual([]);
});

test('curtain closes at arterial gates and bridges join the banks',()=>{
  const c=town(), w=c.wall!;
  expect(w.line[0]).toEqual(w.line.at(-1));
  expect(Math.abs(w.gates.length-c.plan.wall.gates)).toBeLessThanOrEqual(1);
  for(const p of w.gates) {
    expect(dist(p,nearestWallPoint(c,...p)!)).toBeLessThan(.01);
    expect(c.streets.some(s=>s.kind==='arterial' && dist(p,nearest(p,s.points))<15)).toBe(true);
  }
  expect(town(2000).wall).toBeNull();
  for(const p of [c.river![0]!,c.river!.at(-1)!]) expect(p.some(x=>Math.min(x,c.size-x)<.01)).toBe(true);
  expect(c.bridges.length).toBeGreaterThan(0);
  expect(inside(center(c.bridges[0]!.points),c.water[0]!)).toBe(true);
});

test('harbour piers point into the sea',()=>{
  const c=generateCity(7,defaultParams(5000),{...defaultSite(),coast:{angle:0,offset:.5,kind:'sea'}});
  expect(inside([c.size-1,c.size/2],c.water[0]!)).toBe(true);
  expect(c.port.piers.length).toBe(c.plan.port.piers);
  expect(c.port.piers.every(p=>inside(p.at(-1)!,c.water[0]!))).toBe(true);
});

test('spatial edits replay in order and a fixed cathedral replaces the planned one',()=>{
  const c=town(20000), b=c.buildings.find(b=>b.kind==='house')!, at=center(b.polygon);
  const edit:CityEdit={op:'building',at,name:'Abbey <West>',kind:'greatTemple',material:'marble',storeys:4};
  for(const n of [20000,20050]) {
    const changed=town(n,[edit]);
    expect(changed.stats.placed.greatTemple).toBe(1);
    expect(cityName(changed,changed.buildings.find(b=>b.kind==='greatTemple')!)).toBe('Abbey <West>');
  }
  const polygon:Point[]=[[5,5],[20,5],[20,20],[5,20]];
  const list:CityEdit[]=[edit,{op:'add',polygon,kind:'house'},{op:'remove',polygon},
    {op:'ward',at:center(c.wards.at(-1)!.polygon),kind:'park'},
    {op:'road',points:[[100,100],[100,200]],width:10},{op:'wall',points:polygon},
    {op:'gate',at:[10,5]},{op:'tower',at:[20,20]},{op:'remove feature',at:[20,20]}];
  const a=town(20000,list);
  expect(a.stats.skipped).toBe(0);
  expect(a.wall!.gates).toContainEqual([10,5]);
  expect(a.wards.at(-1)!.kind).toBe('park');
  expect(buildingAt(a,10,10)).toBeUndefined();
  expect(a.streets.at(-1)!.width).toBe(10);
  expect(JSON.stringify(a)).toBe(JSON.stringify(town(20000,list)));
  const removed=town(5000,[{op:'wall',points:'none'},{op:'gate',at}]);
  expect(removed.wall).toBeNull();
  expect(removed.stats.skipped).toBe(1);
});

test('a road clears its whole width',()=>{
  const c=town(),at=center(c.buildings[0]!.polygon);
  const points:Point[]=[[0,at[1]],[c.size,at[1]]];
  const cut=town(5000,[{op:'road',points,width:12}]);
  expect(cut.buildings.length).toBeLessThan(c.buildings.length);
  expect(cut.buildings.some(b=>overlaps(b.polygon,points,6))).toBe(false);
});

test('100k generation budget',()=>{
  const start=performance.now(), c=town(100000);
  expect(performance.now()-start).toBeLessThan(10000);
  expect(c.buildings.length).toBeGreaterThan(10000);
},10000);

test('rezoning preserves other wards and respects an earlier road cut',()=>{
  const base=town(), b=base.buildings[0]!, at=center(b.polygon);
  const road:CityEdit={op:'road',points:[[at[0]-60,at[1]],[at[0]+60,at[1]]],width:9};
  const cut=town(5000,[road]), changed=town(5000,[road,{op:'ward',at,kind:'rich'}]);
  expect(changed.buildings.filter(q=>q.ward!==b.ward)).toEqual(cut.buildings.filter(q=>q.ward!==b.ward));
  expect(changed.buildings.some(q=>overlaps(q.polygon,road.points,4.5))).toBe(false);
});

test.each(['organic','grid','radial','castrum','terraced','linear'] as const)('%s layout settles both sides of the valley',layout=>{
  const c=generateCity(8,{...defaultParams(3000),layout},{...river,relief:2,slope:8});
  expect(c.bridges.length).toBeGreaterThan(0);
  expect(c.wards.every(w=>!inside(center(w.polygon),c.water[0]!))).toBe(true);
  expect(c.wall!.gates.length).toBeGreaterThanOrEqual(c.plan.wall.gates-1);
});

test.each([1,2] as const)('streets climb less than radial cuts at relief %i',relief=>{
  const c=generateCity(42,{...defaultParams(3000),layout:relief===2?'terraced':'organic'},
    {...defaultSite(),relief,slope:8,downhill:.6});
  const cell=(x:number)=>Math.round(x*(c.res-1)/c.size);
  const height=([x,y]:Point)=>c.ground[cell(y)*c.res+cell(x)]!;
  const summit=center(c.wards[0]!.polygon);
  let climb=0,radial=0;
  for(const s of c.streets) if(s.kind!=='road') {
    for(let i=1;i<s.points.length;i++) {
      const a=s.points[i-1]!, b=s.points[i]!;
      const t=dist(a,b)/dist(a,summit);
      climb+=Math.abs(height(a)-height(b));
      radial+=Math.abs(height(a)-height([a[0]+t*(a[0]-summit[0]),a[1]+t*(a[1]-summit[1])]));
    }
  }
  expect(radial).toBeGreaterThan(0);
  expect(climb).toBeLessThan(.65*radial);
  expect(c.streets.some(s=>s.kind==='arterial' && s.points.length>2)).toBe(true);
  expect(c.stairs?.length).toBeGreaterThan(0);
  expect(c.buildings.some(b=>b.kind==='parish' && inside(summit,b.polygon))).toBe(true);
});

test('the street village threshold preserves other automatic and explicit layouts',()=>{
  const params=defaultParams(450);
  expect(generateCity(42,params,{...defaultSite(),relief:2}).plan.layout).toBe('terraced');
  expect(generateCity(42,{...params,layout:'organic'},river).plan.layout).toBe('organic');
  expect(town(600).plan.layout).toBe('organic');
});

test('villages have a green and a handful of narrow lanes',()=>{
  const c=town(450);
  expect(c.plan.layout).toBe('linear');
  expect(c.streets.filter(s=>s.kind!=='road').length).toBeLessThanOrEqual(6);
  expect(c.streets.every(s=>s.width<=5)).toBe(true);
  expect(c.gardens?.length).toBeGreaterThan(0);
  expect(renderCity(c).labels).not.toContain('district-name');
  const lane=c.streets.find(s=>s.kind==='arterial')!;
  expect(c.buildings.filter(b=>{
    const p=center(b.polygon);
    return dist(p,nearest(p,lane.points))<25;
  }).length).toBeGreaterThan(.9*c.buildings.length);
});

test('fields stay clear of both banks and the full road width',()=>{
  const c=town(300);
  expect(c.fields.length).toBeGreaterThan(50);
  expect(c.fields.some(f=>c.water.some(w=>overlaps(f.polygon,w)) ||
    c.streets.some(s=>overlaps(f.polygon,s.points,s.width/2)))).toBe(false);
});

test('deepwater piers cluster around the docks',()=>{
  const params=defaultParams(40000);
  params.economy.trade=8;
  const c=generateCity(42,params,{...defaultSite(),coast:{angle:.25,offset:.46,kind:'sea'}});
  const docks=center(c.wards.filter(w=>w.kind==='docks').map(w=>center(w.polygon)));
  expect(c.mole?.length).toBeGreaterThan(2);
  expect(c.port.piers.length).toBeGreaterThan(0);
  expect(c.port.piers.flat().every(p=>dist(p,docks)<c.size*.25)).toBe(true);
});
