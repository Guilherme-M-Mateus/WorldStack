import { Delaunay } from 'd3-delaunay';
import { rng } from '../geo/types.js';
import { area, center, dist, dot, normal, sub, unit } from './geometry.js';
import type { Terrain } from './ground.js';
import type { City, Point, Site, WardKind } from './types.js';

export function districts(city:City,g:Terrain,site:Site,seed:number) {
  const {core,r,river,coast,elevation,dry}=g, {size:s,plan,wards}=city, {layout}=plan;
  const random=rng(seed), target=plan.area*10000;
  const step=Math.min(r*.48,Math.max(51,Math.sqrt(target/3200)));
  const angle=site.river?.angle ?? (site.coast?site.coast.angle+Math.PI/2:0);
  const u=unit(angle), v=normal(u), seeds:Point[]=[];
  if(g.terraces) {
    const bands=Math.max(2,Math.round(r/step)), depth=r/bands;
    // Shared vertices keep the retaining walls continuous, even at switchbacks.
    const count=Math.max(12,Math.ceil(Math.PI*r/step));
    const ring=(j:number)=>Array.from({length:count},(_,i):Point=>{
      const t=(i+(j%2)*.34)*2*Math.PI/count;
      const d=j*depth*g.radius(t);
      return [core[0]+Math.cos(t)*d,core[1]+Math.sin(t)*d];
    });
    let total=0;
    function add(polygon:Point[]) {
      if(area(polygon)<45 || polygon.some(p=>p.some(x=>x<0||x>s))) return;
      const walled=plan.wall.kind!=='none' && total<target*plan.wall.enclose;
      wards.push({polygon,kind:'middle',wealth:.76-.42*Math.min(1,total/target),walled});
      total+=area(polygon);
    }
    const bank=river??coast;
    if(bank) {
      const row=(j:number)=>Array.from({length:2*bands+1},(_,i)=>bank.point((i-bands)*depth,j*depth+Math.sign(j)*bank.width/2));
      for(let j=0;j<(river?bands:2*bands);j++) for(const sign of river?[-1,1]:[-1]) {
        const a=row(sign*(j||.001)), b=row(sign*(j+1));
        for(let i=0;i<2*bands;i++) {
          const poly=[a[i]!,a[i+1]!,b[i+1]!,b[i]!];
          const land=j?poly:bank.land(poly,sign);
          add(coast && river?coast.land(land,-1):land);
        }
      }
    } else {
      let inner=ring(1);
      add(inner);
      for(let j=2;j<=bands;j++) {
        const outer=ring(j);
        for(let i=0;i<count;i++) add([inner.at(i-1)!,outer.at(i-1)!,outer[i]!,inner[i]!]);
        inner=outer;
      }
    }
    const ranked=wards.slice().sort((a,b)=>elevation(center(b.polygon))-elevation(center(a.polygon)));
    const summit=ranked.shift();
    if(summit) summit.kind=plan.counts.citadel?'citadel':'temple';
    for(const kind of ['citadel','temple','market','docks','government','rich','park','industry','craft','poor','farm'] as const) {
      if(kind==='citadel' && !plan.counts.citadel) continue;
      const amount=kind==='park'?1:Math.round((plan.districts[kind]??0)*wards.length);
      for(let i=0;i<amount && ranked.length;i++) {
        const w=kind==='docks'?ranked.pop()!:ranked.shift()!;
        w.kind=kind;
      }
    }
    return;
  }
  const span=Math.ceil(Math.min(s,2.7*r+step*3)/step);
  for (let j=-span;j<=span;j++) for(let i=-span;i<=(layout==='radial'?6*span:span);i++) {
    let a=(i+.5)*step,b=(j+.5)*step;
    const jitter=layout==='grid'||layout==='castrum' && Math.abs(a)<r && Math.abs(b)<.68*r?0:
      .77;
    a+=step*jitter*(random()-.5); b+=step*jitter*(random()-.5);
    if(layout==='radial') {
      if(j<0 || i<0 || i>=Math.max(1,6*j)) continue;
      const t=i*Math.PI/(3*j||1);
      a=j*step*Math.cos(t); b=j*step*Math.sin(t);
    }
    if(layout==='organic') {
      const scale=.8+.23*Math.hypot(a,b)/r;
      a*=scale; b*=scale;
    }
    const p:Point=[core[0]+u[0]*a+v[0]*b,core[1]+u[1]*a+v[1]*b];
    if(p.every(x=>x>=-2*step && x<=s+2*step)) seeds.push(p);
  }
  const vor=Delaunay.from(seeds).voronoi([0,0,s,s]);
  const bearings=site.roads?.map(road=>unit(road.angle));
  const blocks:{cell:number;polygon:Point[];p:Point;h:number;cost:number;size:number}[]=[];
  for(let i=0;i<seeds.length;i++) {
    const cell=vor.cellPolygon(i);
    if(!cell) continue;
    cell.pop();
    const land=coast?coast.land(cell,-1,35):cell;
    for(const polygon of river?[river.land(land,-1,35),river.land(land,1,9)]:[land]) {
      const size=area(polygon);
      if(size<step*step*.09) continue;
      const p=center(polygon), d=sub(p,core), h=elevation(p);
      const cost=(layout==='castrum'?Math.max(Math.abs(dot(u,d)),1.45*Math.abs(dot(v,d))):dist(p,core))+
        Math.abs(h-elevation(core))*.32+(river && river.distance(p)*river.distance(core)<0?r*.09:0);
      const ribbon=bearings?.some(dir=>dot(dir,d)>r*.72 && Math.abs(dot(normal(dir),d))<step*.83);
      blocks.push({cell:i,polygon,p,h,cost:ribbon?Math.max(.76*r,cost-.62*r):cost,size});
    }
  }
  blocks.sort((a,b)=>a.cost-b.cost);
  // Rank the frontier by travel cost. The two sides of a cut cell are a
  // possible crossing, with the bank penalty already included in cost.
  const cells=new Map<number,number[]>();
  blocks.forEach((b,i)=>{
    if(!cells.has(b.cell)) cells.set(b.cell,[]);
    cells.get(b.cell)!.push(i);
  });
  // Grow both bridgeheads together even when the channel spans several cells.
  const seen=new Set<number>(), frontier=new Set<number>(), grown:typeof blocks=[];
  function offer(cell:number) {
    for(const i of cells.get(cell)??[]) if(!seen.has(i)) { seen.add(i); frontier.add(i); }
  }
  let total=0, next=0;
  if(river) for(const sign of [-1,1]) {
    const head=blocks.find(b=>river.distance(b.p)*sign>0);
    if(head) offer(head.cell);
  }
  while(grown.length<blocks.length) {
    if(!frontier.size) {
      while(seen.has(next)) next++;
      offer(blocks[next]!.cell);
    }
    let first=Infinity;
    for(const i of frontier) if(i<first) first=i;
    frontier.delete(first);
    const b=blocks[first]!;
    grown.push(b);
    for(const j of vor.delaunay.neighbors(b.cell)) offer(j);
    const {polygon,p,h,size}=b, d=sub(p,core), down=(d[0]+(river?river.along(p):0))/r;
    const wealth=.64-.22*dist(core,p)/r-.14*down+.14*Math.tanh((h-elevation(core))/20)+.13*Math.exp(-dry(p)/step)+.13*(random()-.5);
    wards.push({polygon,kind:'middle',wealth:Math.min(1,Math.max(0,wealth)),walled:plan.wall.kind!=='none' && total<target*plan.wall.enclose && (!bearings?.length || dist(p,core)<r*Math.sqrt(plan.wall.enclose))});
    total+=size;
    if(total>=target) break;
  }
  const free=new Set(wards.keys()), industry:Point[]=[];
  const order:WardKind[]=['docks','market','citadel','industry','slum','cemetery','farm','rich','government','temple','park','craft','poor','middle'];
  for(const kind of order) {
    let want=(plan.districts[kind]??0)*total;
    if(kind==='park') want=Math.min(want,step*step*Math.min(5,1+Math.floor(wards.length/120)));
    if(!want) continue;
    const ranked=Array.from(free,i=>{
      const {p,h,cost}=grown[i]!, w=wards[i]!, d=cost/r;
      const score=kind==='docks'?-dry(p)/step-.55*d-(river && river.distance(p)>0?4:0):kind==='citadel'?h:kind==='industry'?(p[0]-core[0]+(river?river.along(p):0))/r:
        kind==='slum'?d-Number(w.walled)+Number(industry.some(q=>dist(q,p)<1.6*step)):
        kind==='farm'||kind==='cemetery'?d:kind==='rich'?w.wealth:kind==='poor'?-w.wealth:
        kind==='park'?random()-.9*d:-d;
      return {i,score};
    }).sort((a,b)=>b.score-a.score);
    for(const {i} of ranked) {
      if(want<grown[i]!.size*.45 && !(kind==='market' && i===0)) break;
      const w=wards[i]!;
      w.kind=kind;
      if(kind==='industry') industry.push(grown[i]!.p);
      if(kind==='rich') w.wealth=Math.max(.8,w.wealth);
      if(kind==='poor'||kind==='slum') w.wealth*=kind==='poor'?.63:.24;
      want-=grown[i]!.size;
      free.delete(i);
    }
  }
}
