import { rng } from '../geo/types.js';
import { catalog, kindOf } from './catalog.js';
import { area, center, clip, dist, dot, mix, nearest, normal, overlaps, sub } from './geometry.js';
import { curtainWidth, edge } from './streets.js';
import type { City, Material, Point, Street } from './types.js';

function inset(poly:Point[],roads:Map<string,Street>) {
  let out=poly;
  const c=center(poly);
  poly.forEach((b,i)=>{
    const a=poly.at(i-1)!, n=normal(sub(b,a)), length=dist(a,b);
    if(length<.001) return;
    const sign=Math.sign(dot(n,sub(c,a))), margin=(roads.get(edge(a,b))?.width??4)/2+Math.min(2.85,.85+length*.045);
    out=clip(out,p=>sign*dot(n,sub(p,a))-margin*length);
  });
  return out;
}

type Lot={kind:string; weight:number};
function divide(poly:Point[],lots:Lot[],random:()=>number,place:(poly:Point[],kind:string)=>void,frontage?:Point) {
  if(!lots.length || area(poly)<1) return;
  if(lots.length===1) { place(poly,lots[0]!.kind); return; }
  let axis:Point=[1,0], longest=0;
  poly.forEach((p,i)=>{
    const a=poly.at(i-1)!, len=dist(p,a);
    if(len>longest) { longest=len; axis=sub(p,a); }
  });
  if(frontage) {
    const span=(v:Point)=>{
      const projections=poly.map(p=>dot(p,v));
      return Math.max(...projections)-Math.min(...projections);
    };
    axis=span(frontage)>span(normal(frontage))?frontage:normal(frontage);
  }
  const values=poly.map(p=>dot(p,axis));
  let lo=Math.min(...values),hi=Math.max(...values);
  const sum=lots.reduce((s,l)=>s+l.weight,0);
  let split=1, weight=lots[0]!.weight;
  while(split<lots.length-1 && weight+lots[split]!.weight/2<sum/2) weight+=lots[split++]!.weight;
  const goal=area(poly)*weight/sum*(.97+.06*random());
  let cut=0;
  for(let i=0;i<8;i++) {
    cut=(lo+hi)/2;
    if(area(clip(poly,p=>cut-dot(p,axis)))<goal) lo=cut; else hi=cut;
  }
  divide(clip(poly,p=>cut-dot(p,axis)),lots.slice(0,split),random,place,frontage);
  divide(clip(poly,p=>dot(p,axis)-cut),lots.slice(split),random,place,frontage);
}

export function populate(city:City,seed:number,roads:Map<string,Street>) {
  const {plan,wards}=city;
  const village=!!city.gardens;

  // Index entire buffered segments, including approaches and curved roads that cut across blocks.
  const cells=new Map<number,{line:Point[];radius:number;left:number;right:number;top:number;bottom:number}[]>();
  function reserve(points:Point[],radius:number) {
    for(let i=1;i<points.length;i++) {
      const a=points[i-1]!, b=points[i]!;
      const left=Math.min(a[0],b[0])-radius,right=Math.max(a[0],b[0])+radius;
      const top=Math.min(a[1],b[1])-radius,bottom=Math.max(a[1],b[1])+radius;
      const segment={line:[a,b],radius,left,right,top,bottom};
      for(let x=Math.floor(left/50);x<=right/50;x++) for(let y=Math.floor(top/50);y<=bottom/50;y++) {
        const k=x+y*65536;
        if(!cells.has(k)) cells.set(k,[]);
        cells.get(k)!.push(segment);
      }
    }
  }
  for(const s of city.streets) reserve(s.points,s.width/2+.65);
  for(const line of [...city.port.quays,...city.port.piers,...city.slipways??[]]) reserve(line,city.plan.port.kind==='landing'?16:7);
  for(const shed of city.port.warehouses??[]) reserve([...shed,shed[0]!],1);
  if(city.wall) reserve(city.wall.line,curtainWidth(city.size)/2+1);
  function blocked(poly:Point[]) {
    const xs=poly.map(p=>p[0]),ys=poly.map(p=>p[1]);
    const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    for(let x=Math.floor(l/50);x<=r/50;x++) for(let y=Math.floor(t/50);y<=b/50;y++) {
      for(const s of cells.get(x+y*65536)??[])
        if(s.left<=r && s.right>=l && s.top<=b && s.bottom>=t && overlaps(poly,s.line,s.radius)) return true;
    }
    return false;
  }
  const blocks=wards.map((w,i)=>{
    let poly=inset(w.polygon,roads);
    // Leave room around square corners as well as along the street frontage.
    for(const square of village?[]:city.squares??[]) {
      const p=center(square), radius=dist(square[0]!,p);
      if(!poly.length || dist(p,nearest(p,poly,true))>=radius) continue;
      const direction=sub(center(poly),p), length=Math.hypot(...direction);
      poly=clip(poly,q=>dot(sub(q,p),direction)-radius*length);
    }
    if(village && poly.length) {
      const [a,b]=w.polygon as [Point,Point], n=normal(sub(b,a));
      const sign=Math.sign(dot(n,sub(center(poly),a)));
      const depth=(p:Point)=>sign*dot(n,sub(p,a))/dist(a,b);
      const limit=['market','temple','docks'].includes(w.kind)?10:3;
      poly=clip(poly,p=>depth(p)-limit);
      const rear=clip(poly,p=>depth(p)-limit-13);
      if(area(rear)>5) city.gardens!.push(rear);
      poly=clip(poly,p=>limit+13-depth(p));
    }
    const capacity=['park','cemetery'].includes(w.kind)?0:area(poly);
    return {i,w,poly,p:center(w.polygon),capacity,left:capacity,lots:[] as Lot[],far:Infinity};
  });
  const active=blocks.filter(b=>b.left>20);
  const monument=plan.counts.citadel?'citadel':plan.counts.greatTemple?'greatTemple':plan.counts.parish?'parish':'chapel';
  const summit=city.stairs && plan.counts[monument]?active.find(b=>b.w.kind===(monument==='citadel'?'citadel':'temple')):undefined;
  let slots=60000;
  for(const k of [...catalog].sort((a,b)=>b.size[0]-a.size[0])) {
    if(!plan.counts[k.key] || k.key==='house') continue;
    const quay=city.port.quays[0];
    const destination=k.key==='lighthouse'?city.port.lighthouse:k.key==='shipyard'?quay?.[0]:
      k.key==='warehouse'?quay?.[Math.floor(quay.length/2)]:undefined;
    const preferred=active.filter(b=>k.wards.includes(b.w.kind));
    if(k.spread) for(const b of active) b.far=Infinity;
    for(let i=0;i<plan.counts[k.key]! && slots;i++) {
      let best=-Infinity, chosen;
      for(const group of k.spread?[active]:[preferred,active]) {
        for(const b of group) {
          if(b.left<k.size[0]*1.12) continue;
          const rank=k.wards.indexOf(b.w.kind);
          if(b===summit && k.key!==monument) continue;
          const access=destination?9*dist(destination,b.p)/city.size:0;
          const score=(b===summit?200:0)-access+b.left/b.capacity+(rank<0?0:1/(rank+1))+(k.spread?Math.min(1,b.far/city.size)*100:0);
          if(score>best) { best=score; chosen=b; }
        }
        if(chosen) break;
      }
      if(!chosen) break;
      // Reserve contiguous space before subdivision so large halls get adjacent lots.
      const weight=Math.min(chosen.left,Math.max(k.size[0]*1.45,Math.min(120,k.size[1]*1.3)));
      chosen.lots.push({kind:k.key,weight});
      chosen.left=chosen===summit?0:chosen.left-weight; slots--;
      if(k.spread) for(const b of active) b.far=Math.min(b.far,dist(chosen.p,b.p));
    }
  }
  const households=Math.max(1,plan.density/220,city.era==='industrial'?1.5:1);
  const houses=Math.min(slots,Math.round(plan.households/households));
  const weight=(b:typeof blocks[number])=>b.left/(b.w.kind==='rich'?2.4:b.w.kind==='slum'?.48:b.w.kind==='poor'?.57:.58+b.w.wealth)*(b.w.kind==='farm'?.25:1);
  const total=active.reduce((a,b)=>a+weight(b),0);
  let share=0,assigned=0;
  const materials=Object.entries(plan.materials) as [Material,number][];
  function build(i:number,id:number,rezone=false) {
    const b=blocks[i]!, {poly,w}=b, random=rng(seed+Math.imul(i+1,7919));
    if(['park','cemetery'].includes(w.kind)) return;
    if(rezone) {
      b.lots=[];
      b.left=area(poly);
      const k=catalog.find(k=>k.wards[0]===w.kind && k.category!=='house' && k.size[0]*2<b.left);
      if(k) {
        const weight=Math.max(90,k.size[0]*1.5);
        b.lots.push({kind:k.key,weight}); b.left-=weight;
      }
    }
    share+=weight(b)*houses/(total||1);
    const count=Math.max(0,Math.min(Math.floor(b.left/12),rezone?Math.round(weight(b)*houses/(total||1)):Math.round(share)-assigned));
    assigned+=count;
    for(let j=0;j<count;j++) b.lots.push({kind:'house',weight:b.left/count});
    for(let j=b.lots.length-1;j>0;j--) {
      const k=Math.floor(random()*(j+1));
      [b.lots[k],b.lots[j]]=[b.lots[j]!,b.lots[k]!];
    }
    const frontage=village || w.kind==='middle' || city.stairs && w.polygon.length===4?
      sub(w.polygon[1]!,w.polygon[city.stairs && !city.water.length?2:0]!):undefined;
    const displaced:string[]=[];
    const first=city.buildings.length;
    divide(poly,b.lots,random,(lot,kind)=>{
      const def=kindOf(kind)!, house=kind==='house', wealth=w.wealth+random()*.32-.16;
      const cls=wealth<.14?'destitute':wealth<.4?'poor':wealth<.7?'middling':wealth<.9?'wealthy':'noble';
      const size=area(lot), target=house?Math.min(size*(.82-.23*w.wealth),30+145*w.wealth**2+random()*24):
        Math.min(def.size[1],Math.max(def.size[0],size*.8));
      const poor=w.kind==='poor'||w.kind==='slum', rich=w.kind==='rich';
      const scale=rich?.64+random()*.09:poor?.88+random()*.08:house && w.kind==='middle'?.89:Math.min(.966,Math.sqrt(target/size));
      const c=center(lot), street=nearest(c,village?w.polygon.slice(0,2):poly,!village);
      const front=lot.reduce((a,p)=>dist(p,street)<dist(a,street)?p:a);
      const anchor=b===summit?c:mix(front,c,.025);
      const polygon=lot.map(p=>mix(rich||poor?c:anchor,p,scale+(poor?.08*(random()-.5):0)));
      if(blocked(polygon)) { if(!house) displaced.push(kind); return; }
      let roll=random(),material:Material='stone';
      for(const [m,v] of materials) if((roll-=v)<=0) { material=m; break; }
      if(house && poor) material=random()<.42?'wattle':random()<.65?'thatch':'timber';
      if(house && rich) material=random()<.68?'stone':'brick';
      const storeys=house?Math.max(1,Math.min(7,Math.floor(.6+wealth*2+plan.density/190+random()))):
        def.storeys[0]+Math.floor(random()*(def.storeys[1]-def.storeys[0]+1));
      city.buildings.push({id:id++,polygon,kind,material,storeys,class:cls,ward:i});
    },frontage);
    // Rehouse displaced businesses in the largest available homes on this block.
    if(displaced.length) {
      const homes=city.buildings.slice(first).filter(b=>b.kind==='house').sort((a,b)=>area(b.polygon)-area(a.polygon));
      for(const home of homes) {
        if(!displaced.length) break;
        home.kind=displaced.pop()!;
      }
    }
  }
  for(const b of active) build(b.i,city.buildings.length);
  return (i:number,id:number)=>build(i,id,true);
}
