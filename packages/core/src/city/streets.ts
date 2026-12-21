import { rng } from '../geo/types.js';
import { crossing, normal, dist, dot, mix, nearest, sub, unit } from './geometry.js';
import type { Terrain } from './ground.js';
import type { City, Point, Site, Street } from './types.js';

export const curtainWidth=(size:number)=>Math.max(7,Math.min(20,size/190));
export const key=([x,y]:Point)=>Math.round(x*1000)+','+Math.round(y*1000);
export const edge=(a:Point,b:Point)=>[key(a),key(b)].sort().join('/');
// Adjacent blocks can end at different positions on a shared edge by the water.
// Split the longer edge there to preserve street connectivity.
function joinBanks(city:City) {
  const tips=new Map<string,Point[]>();
  function ray(a:Point,b:Point) {
    return key(a)+'/'+key(mix([0,0],sub(b,a),1/(dist(a,b)||1)));
  }
  for(const w of city.wards) w.polygon.forEach((b,i)=>{
    const a=w.polygon.at(i-1)!;
    for(const [p,q] of [[a,b],[b,a]] as const) {
      const k=ray(p,q);
      if(!tips.has(k)) tips.set(k,[]);
      tips.get(k)!.push(q);
    }
  });
  for(const w of city.wards) w.polygon=w.polygon.flatMap((b,i)=>{
    const a=w.polygon.at(i-1)!, length=dist(a,b);
    for(const [p,q] of [[a,b],[b,a]] as const) {
      const cut=tips.get(ray(p,q))!.find(t=>dist(p,t)<length-.002 && dist(p,t)>.002);
      if(cut) return [cut,b];
    }
    return [b];
  });
}
// A single convex curtain spans both banks, even for disconnected terraces.
function boundary(city:City,coast:Terrain['coast']) {
  const vertices=city.wards.flatMap(w=>w.walled?w.polygon:[]).sort((a,b)=>a[0]-b[0] || a[1]-b[1]);
  function chain() {
    const out:Point[]=[];
    for(const p of vertices) {
      while(out.length>=2) {
        const a=out.at(-2)!, b=out.at(-1)!;
        if(dot(normal(sub(b,a)),sub(p,b))>0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  }
  const line=chain();
  vertices.reverse();
  line.push(...chain());
  if(line.length) line.push(line[0]!);
  if(!coast) return line;
  // Follow inlets where a straight span would put the curtain out to sea.
  const shore=coast.line(0);
  return line.flatMap((b,i)=>{
    if(!i) return [b];
    const a=line[i-1]!,t=coast.along(a),span=coast.along(b)-t;
    if(Math.abs(span)<.01) return [b];
    const cuts=shore.filter(p=>{
      const u=(coast.along(p)-t)/span;
      return u>0 && u<1 && coast.distance(mix(a,b,u))>.01;
    });
    if(span<0) cuts.reverse();
    return [...cuts,b];
  });
}
export function fortify(city:City,line:Point[],gates?:Point[]) {
  if(line.length<3) { city.wall=null; return; }
  if(dist(line[0]!,line.at(-1)!)) line=[...line,line[0]!];
  const {kind,towers}=city.plan.wall;
  if(!gates) {
    gates=[];
    for(const s of city.streets) if(s.kind==='arterial') for(let i=1;i<line.length;i++) {
      const p=crossing(line[i-1]!,line[i]!,s.points[0]!,s.points[1]!);
      if(p && gates.every(q=>dist(p,q)>10)) gates.push(p);
    }
  }
  if(kind==='bastion') {
    const points:Point[]=[];
    for(const p of line.slice(0,-1))
      if([...gates,...points].every(q=>dist(p,q)>curtainWidth(city.size)*2.5)) points.push(p);
    city.wall={kind,line,towers:points,gates};
    return;
  }
  const lengths=line.map((p,i)=>i?dist(p,line[i-1]!):0);
  const length=lengths.reduce((a,b)=>a+b), count=towers||Math.round(length/60);
  const points:Point[]=[];
  let j=1,start=0;
  for(let i=0;i<count && length;i++) {
    const t=i*length/count;
    while(j<line.length-1 && t>start+lengths[j]!) start+=lengths[j++]!;
    const a=line[j-1]!,b=line[j]!, fraction=(t-start)/(lengths[j]||1);
    const p=fraction*lengths[j]!<10?a:(1-fraction)*lengths[j]!<10?b:mix(a,b,fraction);
    if(gates.every(q=>dist(p,q)>7) && dist(points.at(-1)??[-100,-100],p)>6) points.push(p);
  }
  city.wall={kind:kind==='none'?'stone':kind,line,towers:points,gates};
}

function crossingOnWall(a:Point,b:Point,line:Point[]) {
  for(let i=1;i<line.length;i++) {
    const hit=crossing(a,b,line[i-1]!,line[i]!);
    if(hit) return hit;
  }
  const p=nearest(a,line);
  return dist(p,a)<.01?p:undefined;
}

// A street village is surveyed in pairs of crofts, with the lane as their common frontage.
export function lanes(city:City,g:Terrain,seed:number,n:number) {
  const {size,plan,wards}=city, bank=g.river??g.coast, random=rng(seed);
  city.gardens=[];
  const half=Math.min(size*.41,Math.max(45,n*(plan.layout==='linear'?1.04:.67))), segments=Math.ceil(half/46)*2;
  const dir=unit(.29+random()*.42), mid=size/2;
  const gates:Point[]=[];
  const at=(t:number,d=0):Point=>bank?bank.point(t,d-bank.width/2-52):
    [mid+t*dir[0]-d*dir[1],mid+t*dir[1]+d*dir[0]];
  const line=Array.from({length:segments+1},(_,i)=>at(half*(2*i/segments-1),(plan.layout==='linear'?5:10)*Math.sin((i-segments/2)*1.31)));
  const roads=new Map<string,Street>(), main:Street={points:line,width:5,kind:'arterial'};
  city.streets.push(main);
  const c=segments/2;
  for(const sign of [-1,1]) {
    const back=line.map((_,i)=>at(half*(2*i/segments-1),sign*(32+random()*11)));
    for(let i=0;i<segments;i++) {
      const a=line[i]!, b=line[i+1]!;
      roads.set(edge(a,b),main);
      const polygon=[a,b,back[i+1]!,back[i]!];
      if(polygon.some(p=>g.dry(p)<0 || p.some(x=>x<0||x>size))) continue;
      const kind=i===c?(sign===1 && bank?'docks':'temple'):i===c-1?'market':
        Math.abs(i-c)>1 && random()<.24?'farm':'middle';
      wards.push({polygon,kind,wealth:.33+random()*.34,walled:plan.wall.kind!=='none'});
    }
    const tip=line[sign<0?0:segments]!;
    gates.push(tip);
    let lo=half,hi=size;
    for(let i=0;i<30;i++) {
      const t=(lo+hi)/2;
      if(at(sign*t).every(x=>x>=0&&x<=size)) lo=t; else hi=t;
    }
    city.streets.push({kind:'road',points:[tip,at(sign*lo)],width:4});
    if(sign===1 || plan.layout!=='linear') {
      const a=line[c]!, b=back[c]!;
      const lane:Street={points:[a,b],kind:'street',width:3};
      roads.set(edge(a,b),lane);
      if(bank && sign===1) {
        const near=bank.point(0,-bank.width/2);
        lane.points.push(near);
        if(g.river && n>=800) {
          const far=bank.point(0,bank.width/2);
          const bridge:Street={points:[near,far],width:5,kind:'arterial'};
          city.bridges.push(bridge);
          city.streets.push(bridge);
          const end=bank.point(0,bank.width/2+55);
          const spur:Street={points:[far,end],kind:'street',width:4};
          city.streets.push(spur);
          roads.set(edge(far,end),spur);
          for(const side of [-1,1]) {
            const polygon=[far,end,bank.point(30*side,bank.width/2+55),bank.point(30*side,bank.width/2+3)];
            wards.push({polygon:bank.land(polygon,1),kind:'middle',wealth:.4,walled:false});
          }
        }
      }
      if(plan.wall.gates>2) gates.push(b);
      if(plan.layout!=='linear' && (sign<0 || !bank)) {
        // Extend the church lane between two short rows behind the green.
        let prev=b;
        for(let j=1;j<=2;j++) {
          const next=at(j*5,sign*(44+38*j));
          for(const side of [-1,1]) {
            const polygon=[prev,next,at(j*5+side*30,sign*(44+38*j)),at((j-1)*5+side*30,sign*(44+38*(j-1)))];
            if(polygon.every(p=>g.dry(p)>0 && p.every(x=>x>0 && x<size)))
              wards.push({polygon,kind:j===2?'temple':'middle',wealth:.52,walled:plan.wall.kind!=='none'});
          }
          roads.set(edge(prev,next),lane);
          lane.points.push(next);
          prev=next;
        }
      }
      city.streets.push(lane);
    }
  }
  city.squares=[[line[c-1]!,at(-12,-9),at(10,-7),line[c+1]!,at(12,10),at(-10,7)]];
  if(plan.wall.kind!=='none') {
    const curtain=boundary(city,g.coast);
    if(curtain.length) fortify(city,curtain,gates.map(p=>nearest(p,curtain)));
  }
  return roads;
}

// Keep each bend local even when the approach spans kilometres.
function switchbacks(a:Point,b:Point,g:Terrain,approach=false) {
  const length=dist(a,b), turns=approach?Math.min(7,Math.ceil(length/85)):1;
  if(length<22) return [a,b];
  const grade=Math.abs(g.elevation(a)-g.elevation(b))/length;
  const amplitude=Math.min(approach?54:19,length/(turns+1)*.86)*Math.min(1,grade*4);
  const [x,y]=sub(b,a), points=[a];
  for(let i=1;i<turns*10;i++) {
    const t=i/(turns*10), p=mix(a,b,t);
    const wave=t*turns*Math.PI;
    const bend=amplitude*Math.sin(wave)*(1+.17*Math.sin(wave*.63))/length;
    const q:Point=[p[0]-y*bend,p[1]+x*bend];
    if(g.dry(q)<5) return [a,b];
    points.push(q);
  }
  return [...points,b];
}

export function streets(city:City,g:Terrain,seed:number,n:number,mapped:Site['roads']=[]) {
  const {wards,plan,size}=city, {river,core,r,elevation}=g, random=rng(seed);
  if(city.water.length) joinBanks(city);
  const points:Point[]=[], ids=new Map<string,number>(), adj:number[][]=[], streets=new Map<string,Street>();
  function vertex(p:Point) {
    let i=ids.get(key(p));
    if(i===undefined) { ids.set(key(p),i=points.length); points.push(p); adj.push([]); }
    return i;
  }
  function link(a:Point,b:Point,bridge=false) {
    const i=vertex(a), j=vertex(b), k=edge(a,b);
    if(streets.has(k)||i===j) return;
    adj[i]!.push(j); adj[j]!.push(i);
    const steep=g.terraces && !bridge && Math.abs(elevation(a)-elevation(b))>dist(a,b)*.085;
    const alley=steep || !g.terraces && random()<.48;
    const variation=plan.layout==='organic'?Math.round(Math.sin(a[0]+b[1])*.7)*.5:0;
    const s:Street={points:[a,b],width:bridge?13:(alley?4:8)+variation,kind:bridge?'arterial':alley?'alley':'street'};
    streets.set(k,s);
    if(bridge) city.bridges.push(s);
  }
  for(const w of wards) w.polygon.forEach((b,i)=>link(w.polygon.at(i-1)!,b));
  if(!points.length) return;
  const closest=(p:Point,list=points)=>list.reduce((a,b)=>dist(p,a)<dist(p,b)?a:b);
  const dry=points.filter(p=>g.dry(p)>12);
  const root=vertex(closest(core,dry.length?dry:points));
  if(river) {
    const left=points.filter(p=>river.distance(p)<0), right=points.filter(p=>river.distance(p)>0);
    if(left.length && right.length) for(let i=0;i<Math.min(6,Math.ceil(n/15000));i++) {
      const t=river.along(core)+r*Math.ceil(i/2)*.45*(i%2?1:-1);
      const a=closest(river.point(t,-river.width/2),left), b=closest(river.point(t,river.width/2),right);
      if(city.bridges.every(s=>dist(s.points[0]!,a)>30)) link(a,b,true);
    }
  }
  // Relax both directions until every junction has its cheapest uphill route.
  const costs=new Float64Array(points.length).fill(Infinity), prev=new Int32Array(points.length).fill(-1);
  const queue=[root], pending=new Set(queue);
  costs[root]=0;
  for(let k=0;k<queue.length;k++) {
    const i=queue[k]!,a=points[i]!;
    pending.delete(i);
    for(const j of adj[i]!) {
      const b=points[j]!, cost=costs[i]!+dist(a,b)+2*Math.abs(elevation(a)-elevation(b));
      if(cost>=costs[j]!) continue;
      costs[j]=cost; prev[j]=i;
      if(!pending.has(j)) { queue.push(j); pending.add(j); }
    }
  }
  const line=boundary(city,g.coast), gates:Point[]=[];
  const count=Math.min(8,plan.wall.gates||2+Math.floor(n/3000));
  const outer=points.filter((_,i)=>Number.isFinite(costs[i]));
  function artery(end:Point) {
    let j=vertex(end), gate:Point|undefined;
    while(prev[j]!>=0) {
      const a=points[j]!, b=points[prev[j]!]!, s=streets.get(edge(a,b))!;
      s.kind='arterial'; s.width=13;
      if(line.length && !gate && gates.every(q=>dist(q,a)>14)) {
        gate=crossingOnWall(a,b,line);
      }
      j=prev[j]!;
    }
    if(gate && gates.length<plan.wall.gates) gates.push(gate);
  }
  const junction=points[root]!;
  function edgePoint(start:Point,dir:Point):Point {
    const reach=Math.min(...dir.map((d,k)=>d>0?(size-start[k]!)/d:d<0?-start[k]!/d:Infinity));
    return [start[0]+reach*dir[0],start[1]+reach*dir[1]];
  }
  const approaches=[...mapped];
  if(mapped.length && n>=20000) {
    for(let i=0;i<8 && approaches.length<mapped.length+2;i++) {
      const angle=i*Math.PI/4;
      if(approaches.every(a=>Math.cos(angle-a.angle)<.65) && g.dry(edgePoint(junction,unit(angle)))>0)
        approaches.push({angle,kind:'track'});
    }
  }
  for(const [index,{angle,kind}] of approaches.entries()) {
    const start=junction, exit=edgePoint(start,unit(angle));
    const minor=index>=mapped.length, width=minor?5:kind==='track'?8:13;
    city.streets.push({kind:minor?'road':'arterial',points:[start,exit],width});
    for(let i=1;i<line.length;i++) {
      const gate=crossing(start,exit,line[i-1]!,line[i]!);
      if(gate && gates.every(p=>dist(p,gate)>1)) gates.push(gate);
    }
    if(river) {
      const hits:Point[]=[];
      const water=city.water.at(-1)!;
      water.forEach((p,i)=>{
        const hit=crossing(start,exit,water.at(i-1)!,p);
        if(hit) hits.push(hit);
      });
      hits.sort((a,b)=>dist(a,start)-dist(b,start));
      for(let i=1;i<hits.length;i+=2) city.bridges.push({width,points:hits.slice(i-1,i+1)});
    }
  }
  const inland=g.coast?sub(core,g.coast.point(0)):null;
  const bearing=inland?Math.atan2(inland[1],inland[0]):.28;
  for(let i=0;i<(mapped.length?0:count);i++) {
    const angle=bearing+((i+(inland ? .5 : 0))/count-.5)*(inland?Math.PI:2*Math.PI);
    const dir=unit(angle);
    const score=(a:Point)=>dot(sub(a,core),dir)-.32*Math.abs(dot(sub(a,core),[-dir[1],dir[0]]));
    const end=outer.reduce((a,b)=>score(a)>score(b)?a:b);
    artery(end);
    const exit=edgePoint(end,dir);
    const route=g.terraces?switchbacks(end,exit,g,true):[end,exit];
    if(g.dry(exit)>0) city.streets.push({kind:'road',points:route,width:6});
  }

  if(line.length) {
    const candidates=line.filter(p=>prev[ids.get(key(p))!]!>=0);
    while(!mapped.length && gates.length<plan.wall.gates && candidates.length) {
      const far=(p:Point)=>Math.min(...gates.map(q=>dist(p,q)));
      const p=candidates.reduce((a,b)=>far(a)>far(b)?a:b);
      if(far(p)<=14) break;
      artery(p);
      candidates.splice(candidates.indexOf(p),1);
    }
    fortify(city,line,gates);
  }
  if(g.terraces) {
    city.stairs=[];

    let cross=0;
    for(const [k,s] of streets) {
      const [a,b]=s.points as [Point,Point];
      if(s.kind==='alley') {
        if(++cross%4) streets.delete(k);
        else city.stairs.push(s.points);
      } else if(s.kind==='arterial' && s.width===13 && !city.bridges.includes(s) &&
        Math.abs(elevation(a)-elevation(b))>dist(a,b)*.12) {
        s.points=switchbacks(a,b,g);
      }
    }
  }
  city.streets.push(...streets.values());
  city.squares=[];
  for(let i=0;i<1+Math.floor(n/10000);i++) {
    const p=i && dry.length?dry[Math.floor(random()*dry.length)]!:points[root]!;
    const w=i?6:9;
    city.squares.push([[p[0]-w,p[1]-w],[p[0]+w,p[1]-w],[p[0]+w,p[1]+w],[p[0]-w,p[1]+w]]);
  }
  return streets;
}

// Keep junctions, gates and bridge abutments fixed. Sample the bends once for
// subdivision, picking, field clipping and ink alike.
export function bendStreets(city:City,g:Terrain,seed:number) {
  const random=rng(seed+617), regular=['grid','castrum'].includes(city.plan.layout);
  const gates=city.wall?.gates??[];
  for(const s of city.streets) {
    if(city.bridges.includes(s) || city.stairs?.includes(s.points)) continue;
    const out=[s.points[0]!];
    for(let i=1;i<s.points.length;i++) {
      const start=s.points[i-1]!,end=s.points[i]!,length=dist(start,end);
      const pins=length<65 && !end.some(v=>Math.min(v,city.size-v)<.01)?[]:[...gates,...city.bridges.flatMap(b=>b.points)]
        .filter(p=>dist(p,start)+dist(p,end)-length<.00001 && dist(p,start)>1 && dist(p,end)>1)
        .sort((a,b)=>dist(a,start)-dist(b,start));
      for(const b of [...pins,end]) {
        const a=out.at(-1)!, len=dist(a,b);
        const outside=s.kind==='road'||b.some(x=>Math.min(x,city.size-x)<.01);
        const count=len<18?1:outside?Math.max(8,Math.ceil(len/16)):Math.max(4,Math.ceil(len/10));
        const [x,y]=normal(sub(b,a)), phase=random()*6.28;
        const amplitude=outside?Math.min(48,len*.085):Math.min(regular?.42:2.1,len*.045);
        for(let j=1;j<count;j++) {
          const t=j/count,p=mix(a,b,t);
          const wave=Math.sin(t*Math.PI)*(.78*Math.sin(phase+t*len/(outside?67:26))+.32*Math.sin(phase+t*len/(outside?31:15)));
          const offset=(v:number):Point=>[p[0]+x*v/len,p[1]+y*v/len];
          let q=offset(amplitude*wave);
          if(outside && city.relief) {
            const prev=out.at(-1)!, grade=(v:Point)=>Math.abs(g.elevation(v)-g.elevation(prev));
            const alt=offset(amplitude*wave*.65);
            if(grade(alt)+dist(alt,q)*.12<grade(q)) q=alt;
          }
          if(g.dry(q)<s.width/2 || q.some(v=>v<0||v>city.size)) q=p;
          out.push(q);
        }
        out.push(b);
      }
    }
    if(out.at(-1)!.some(v=>Math.min(v,city.size-v)<.01)) {
      // Stop at the first unbridged shore, even for narrow channels between samples.
      for(let j=1;j<out.length;j++) {
        const a=out[j-1]!,b=out[j]!;
        if(city.bridges.some(bridge=>dist(a,nearest(a,bridge.points))<.01 && dist(b,nearest(b,bridge.points))<.01)) continue;
        if(g.dry(b)<-.01 || g.river && g.river.distance(a)*g.river.distance(b)<0) {
          out.length=j;
          break;
        }
      }
    }
    s.points=out;
  }
  city.streets=city.streets.filter(s=>s.points.length>1);
}
