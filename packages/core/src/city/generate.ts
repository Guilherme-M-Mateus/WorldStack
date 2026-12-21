import { Delaunay } from 'd3-delaunay';
import { rng } from '../geo/types.js';
import { kindOf } from './catalog.js';
import { area, center, clip, dist, dot, inside, normal, project, nearest, overlaps, sub, unit } from './geometry.js';
import { terrain, type Terrain } from './ground.js';
import { populate } from './lots.js';
import { planCity } from './plan.js';
import { bendStreets, fortify, lanes, streets } from './streets.js';
import { districts } from './wards.js';
import type { City, CityEdit, CityParams, Point, Site } from './types.js';

function harbour(city:City,g:Terrain,seed:number,edits:CityEdit[]) {
  const {size,port,plan}=city, {river,coast,core}=g, shore=coast??river, random=rng(seed);
  const {kind,quay,piers,shipyards,lighthouse}=plan.port;
  if(!shore || kind==='none') return;
  const landing=kind==='landing', small=kind==='harbour';
  const docks=city.wards.filter(w=>w.kind==='docks').map(w=>center(w.polygon));
  const hub=shore.along(docks.length?center(docks):core);
  const length=Math.min(size*.22,Math.max(60,quay));
  const bank=(t:number,d=0)=>shore.point(t,d-shore.width/2);
  const depth=coast?Math.min(170,length*.39):shore.width*.31;
  city.shallows=(coast?[0]:[-1,1]).map(side=>{
    const edge=side*shore.width/2;
    return [...shore.line(edge),...shore.line(edge-(side||-1)*depth*.4).reverse()];
  });
  const additions=edits.flatMap(e=>e.op==='add'?[e.polygon]:[]);
  const roads=[...city.streets,...city.bridges,...edits.flatMap(e=>e.op==='road'?[e]:[])].flatMap(s=>{
    const r=city.bridges.includes(s)?s.width*1.5:s.width/2;
    return s.points.slice(1).flatMap((b,i)=>{
      const a=s.points[i]!;
      if(Math.min(g.dry(a),g.dry(b))>45+dist(a,b)) return [];
      return [{line:[a,b],r,x:Math.min(a[0],b[0])-r,X:Math.max(a[0],b[0])+r,y:Math.min(a[1],b[1])-r,Y:Math.max(a[1],b[1])+r}];
    });
  });
  function clear(line:Point[],radius:number) {
    if(additions.some(poly=>overlaps(poly,line,radius))) return false;
    return line.every((b,i)=>{
      const a=line[i-1]??b;
      return b.every(v=>v>radius && v<size-radius) && !roads.some(s=>
        s.x<=Math.max(a[0],b[0])+radius && s.X>=Math.min(a[0],b[0])-radius &&
        s.y<=Math.max(a[1],b[1])+radius && s.Y>=Math.min(a[1],b[1])-radius &&
        overlaps([a,b],s.line,s.r+radius));
    });
  }
  if(landing) {
    for(const t of [hub,hub+26,hub-26,hub+50,hub-50]) {
      const line=[bank(t),bank(t,Math.min(11,depth))];
      if(clear(line,16)) { port.piers.push(line); break; }
    }
    return;
  }
  // Split only at obstructions, leaving the full bridgehead and turning space free.
  const warehouses:Point[][]=[];
  port.warehouses=warehouses;
  const runs:number[][]=[];
  let run:number[]=[];
  for(let t=hub-length/2;t<=hub+length/2;t+=4) {
    if(!clear([bank(t-4),bank(t)],6)) { run=[]; continue; }
    if(!run.length) runs.push(run);
    run.push(t);
  }
  const spans=runs.filter(r=>r.length>=6).sort((a,b)=>b.length-a.length);
  const main=spans[0];
  if(!main) return;
  for(const span of spans) {
    port.quays.push(span.map(t=>bank(t)));
    const points=span.map(t=>bank(t,-9));
    city.streets.push({kind:'street',width:5,points});
    // Connect each end to a bank street through a gap in the sheds.
    for(const t of [span[0]!,span.at(-1)!]) {
      const start=bank(t,-9), target=bank(t,-35);
      let best=17,end:Point|undefined;
      for(const road of roads) {
        const p=nearest(target,road.line),d=dist(p,target);
        if(d<best && g.dry(p)>29 && Math.abs(shore.along(p)-t)<3) { best=d; end=p; }
      }
      if(end) city.streets.push({kind:'alley',points:[start,end],width:3});
    }
    // Long, narrow sheds open onto the landward edge of the quay street.
    for(let i=2;i<span.length-4;i+=3) {
      const t=span[i]!, end=t+10;
      const shed=[bank(t,-14),bank(end,-14),bank(end,-26),bank(t,-26)];
      if(clear([...shed,shed[0]!],1) && !overlaps(shed,points,2.9) &&
         !roads.some(s=>inside(s.line[0]!,shed)) && shed.every(p=>g.dry(p)>12))
        warehouses.push(shed);
    }
  }
  const lo=main[0]!, hi=main.at(-1)!, span=hi-lo;
  if(coast && span>45) {
    const reach=Math.min(depth,span*.48);
    const arm=(t:number,sign:number)=>[bank(t),bank(t-sign*9,reach*.63),bank(t+sign*span*.11,reach),bank(t+sign*span*.38,reach*1.07)];
    const left=arm(lo,1),right=arm(hi,-1);
    if(clear(left,9)) city.mole=left;
    if(clear(right,9)) port.breakwater=right;
    if(lighthouse || kind==='naval'||kind==='deepwater') port.lighthouse=city.mole?.at(-1)??port.breakwater?.at(-1)??null;
  }
  const count=Math.min(piers,coast?6:3);
  for(let i=0;i<count;i++) {
    const t=lo+span*(i+1)/(count+1);
    const line=[bank(t),bank(t,coast?Math.min(39,span*.19):Math.min(11,depth))];
    if(clear(line,4)) port.piers.push(line);
  }
  city.slipways=[];
  if(coast) for(let i=0;i<shipyards;i++) {
    const t=hub+length/2+29+i*19, line=[bank(t,-10),bank(t,22)];
    if(clear(line,7)) city.slipways.push(line);
  }
  const bridge=Math.max(-Infinity,...city.bridges.map(b=>shore.along(center(b.points))));
  const ships:NonNullable<typeof port.ships>=[];
  port.ships=ships;
  const berth=(t:number,d:number,scale:number,type:string,across=false)=>{

    const at=bank(t,d),[x,y]=sub(bank(t+10),bank(t-10)),angle=Math.atan2(y,x)+(across?Math.PI/2:0);
    const hull=[-1,1].map(sign=>[at[0]+sign*20*scale*Math.cos(angle),at[1]+sign*20*scale*Math.sin(angle)] as Point);
    if(!clear(hull,7*scale) || hull.some(p=>g.dry(p)>-5*scale || !coast && shore.distance(p)>-5*scale) ||
      port.piers.some(p=>overlaps(hull,p,7*scale+4))) return;
    if(ships.some(s=>dist(s.at,at)<7*(scale+s.scale))) return;
    ships.push({at,angle,scale,kind:type});
  };
  if(coast && span>165) for(const pier of port.piers)
    berth(shore.along(pier[0]!)+10,26,.54,small?'boat':kind,true);
  for(const r of spans) {
    for(let t=r[0]!+(small?9:16);t<r.at(-1)!-(small?7:12);t+=small?21:42) {
      const type=small?'boat':!coast && t<bridge?'barge':kind;
      const scale=Math.min(small?.31:type==='barge'?.65:.86,coast?1:shore.width/42);
      berth(t,4+scale*7,scale,type);
      if(!coast && random()<.48) berth(t,6+scale*20,scale,type);
    }
  }
  if(coast) for(let i=0;i<Math.min(5,Math.floor(span/65));i++)
    berth(lo+43+i*65,depth*1.35+random()*80,small?.7:1.28,kind);
}
function countryside(city:City,g:Terrain,site:Site,seed:number) {
  const {size:s}=city, {river,coast,r,core}=g, random=rng(seed);
  const forest=/forest|taiga|wood|mangrove/i.test(site.biome), arid=/desert|Dunes|Ice/i.test(site.biome);
  const step=s/19, reach=Math.max(r*(forest?1.85:2.55),forest?160:235);
  const seeds=Array.from({length:390},():Point=>[random()*s,random()*s]);
  const vor=Delaunay.from(seeds).voronoi([0,0,s,s]);
  const segments=city.streets.flatMap(st=>st.points.slice(1).map((b,i)=>({
    a:st.points[i]!,b,width:st.width/2+.65
  })));
  const blocks=city.wards.map(({polygon:poly})=>{
    const p=center(poly);
    return {p,poly,radius:Math.max(...poly.map(q=>dist(q,p)))};
  });
  city.tracks=[];
  for(let i=0;i<seeds.length;i++) {
    const cell=vor.cellPolygon(i);
    if(!cell) continue;
    cell.pop();
    const p=center(cell), radius=Math.max(...cell.map(q=>dist(q,p))), d=dist(core,p);
    if(!city.gardens && d+radius<r*.8) continue;
    const nearby=blocks.filter(b=>Math.abs(p[0]-b.p[0])<radius+b.radius && dist(p,b.p)<radius+b.radius);
    if(!city.gardens && nearby.some(b=>inside(p,b.poly))) continue;
    const roads=segments.filter(({a,b,width})=>p[0]+radius+width>=Math.min(a[0],b[0]) &&
      p[0]-radius-width<=Math.max(a[0],b[0]) && dist(p,project(p,a,b))<=radius+width);
    const land=coast?coast.land(cell,-1,2):cell;
    let plots=river?[river.land(land,-1,2),river.land(land,1,2)]:[land];
    for(const {a,b,width} of roads) {
      const n=normal(sub(b,a)), length=dist(a,b);
      if(!length) continue;
      plots=plots.flatMap(poly=>!poly.length || !overlaps(poly,[a,b],width)?[poly]:
        [-1,1].map(sign=>clip(poly,q=>sign*dot(sub(q,a),n)-length*width)));
    }
    const cultivated=random()<Math.min(1,1.95-2*d/reach+.074*site.fertility)*(arid?.25:1);
    for(let poly of plots) {
      if(area(poly)<step*step*.045) continue;
      // Trim the farm belt to the nearest urban frontage instead of dropping entire fields.
      for(const block of nearby) {
        if(!poly.length || !overlaps(poly,block.poly)) continue;
        const c=center(poly);
        if(inside(c,block.poly)) { poly=[]; break; }
        const foot=nearest(c,block.poly,true), axis=sub(c,foot), setback=dist(c,foot)*2;
        poly=clip(poly,q=>dot(sub(q,foot),axis)-setback);
      }
      if(area(poly)<step*step*.045 || nearby.some(b=>overlaps(poly,b.poly))) continue;
      const c=center(poly);
      const steep=(site.relief || site.slope>9 || g.terraces) && [c,...poly].some(([x,y])=>{
        const h=s/city.res;
        return Math.hypot(g.elevation([x+h,y])-g.elevation([x-h,y]),
          g.elevation([x,y+h])-g.elevation([x,y-h]))>h*.38;
      });
      if(!cultivated || steep) {
        const count=area(poly)/(step*step)*(arid?1:forest?76:steep?12:random()<.3?38:4);
        for(let j=0;j<count;j++) {
          const q:Point=[p[0]+(random()*2-1)*radius,p[1]+(random()*2-1)*radius];
          if(inside(q,poly)) city.trees.push(q);
        }
        continue;
      }
      const kind=d<r*1.38 && random()<.7?'orchard':random()<.12+.36*d/reach?'pasture':'strips';
      const axis=unit(Math.floor(random()*2)*Math.PI/2+.28+.35*random());
      const values=poly.map(q=>dot(q,axis)), lo=Math.min(...values), hi=Math.max(...values);
      const count=kind==='strips' && city.era==='medieval'?Math.max(2,Math.round((hi-lo)*6/step)):1;
      for(let j=0;j<count;j++) {
        const left=lo+(hi-lo)*j/count,right=lo+(hi-lo)*(j+1)/count;
        const polygon=clip(clip(poly,q=>dot(q,axis)-left),q=>right-dot(q,axis));
        if(area(polygon)>2) city.fields.push({kind,polygon});
      }
      if(roads.length) {
        const road=roads[0]!;
        const gap=(q:Point)=>dist(q,project(q,road.a,road.b));
        const a=poly.reduce((a,b)=>gap(a)<gap(b)?a:b);
        const q=project(a,road.a,road.b);
        if(dist(a,q)<10) city.tracks.push([q,a,poly[(poly.indexOf(a)+1)%poly.length]!]);
      }
    }
  }

}

function replay(city:City,edits:CityEdit[],rezone:(i:number,id:number)=>void) {
  let id=city.buildings.length;
  const fixed=new Set<number>(), cuts:Extract<CityEdit,{op:'road'}>[]=[];
  for(const e of edits) {
    const {buildings,wall,wards,port}=city;
    if(e.op==='building') {
      let best=15,b;
      for(const item of buildings) {
        const d=inside(e.at,item.polygon)?0:dist(e.at,nearest(e.at,item.polygon,true));
        if(d<=best) { best=d; b=item; }
        if(!d) break;
      }
      if(!b) { city.stats.skipped++; continue; }
      const {op,at,...changes}=e;
      Object.assign(b,changes);
      fixed.add(b.id);
    } else if(e.op==='remove'||e.op==='add') {
      city.buildings=buildings.filter(b=>e.op==='remove'?!inside(center(b.polygon),e.polygon):!overlaps(b.polygon,e.polygon));
      if(e.op==='remove' && buildings.length===city.buildings.length) city.stats.skipped++;
      if(e.op==='add') {
        fixed.add(id);
        city.buildings.push({id:id++,polygon:e.polygon,kind:e.kind,material:e.material??'stone',storeys:e.storeys??1,
          class:'middling',ward:wards.findIndex(w=>inside(center(e.polygon),w.polygon))});
      }
    } else if(e.op==='road') {
      cuts.push(e);
      city.streets.push({kind:'street',points:e.points,width:e.width});
      city.buildings=buildings.filter(b=>!overlaps(b.polygon,e.points,e.width/2));
    } else if(e.op==='ward') {
      const i=wards.findIndex(w=>inside(e.at,w.polygon));
      if(i<0) { city.stats.skipped++; continue; }
      const w=wards[i]!;
      w.kind=e.kind;
      w.wealth=e.kind==='rich'?.88:e.kind==='poor'?.25:e.kind==='slum'?.1:.5;
      city.buildings=buildings.filter(b=>b.ward!==i);
      const before=city.buildings.length;
      rezone(i,id);
      id+=city.buildings.length-before;
      const additions=city.buildings.slice(0,before).filter(b=>fixed.has(b.id));
      city.buildings=city.buildings.filter((b,j)=>j<before ||
        !cuts.some(s=>overlaps(b.polygon,s.points,s.width/2)) && !additions.some(a=>overlaps(b.polygon,a.polygon)));
    } else if(e.op==='wall') {
      fortify(city,e.points==='none'?[]:e.points);
      for(const w of wards) w.walled=!!city.wall && inside(center(w.polygon),city.wall.line);
    } else if(e.op==='remove feature') {
      const at=e.at;
      let best=20,remove:(()=>void)|undefined;
      function check<T>(list:T[],point:(item:T)=>Point) {
        list.forEach((v,i)=>{
          const d=dist(point(v),at);
          if(d<=best) { best=d; remove=()=>list.splice(i,1); }
        });
      }
      if(wall) { check(wall.gates,p=>p); check(wall.towers,p=>p); }
      check(city.bridges,b=>nearest(at,b.points)); check(port.piers,p=>nearest(e.at,p));
      if(remove) {
        const bridges=new Set(city.bridges);
        remove();
        city.streets=city.streets.filter(s=>!bridges.has(s) || city.bridges.includes(s));
      } else city.stats.skipped++;
    } else if(wall) wall[e.op==='tower'?'towers':'gates'].push(nearest(e.at,wall.line));
    else city.stats.skipped++;
  }
  const {placed}=city.stats;
  for(const b of city.buildings) if(fixed.has(b.id)) placed[b.kind]=(placed[b.kind]??0)+1;
  for(const b of city.buildings) if(!fixed.has(b.id)) {
    if(kindOf(b.kind)?.notable && (placed[b.kind]??0)>=(city.plan.counts[b.kind]??0)) b.kind='house';
    placed[b.kind]=(placed[b.kind]??0)+1;
  }
}

export function generateCity(seed:number,params:CityParams,site:Site,edits:CityEdit[]=[]):City {
  const plan=planCity(params,site);
  if(params.layout==='auto' && !params.overrides.layout && params.population<600 && plan.layout==='organic') plan.layout='linear';
  const r=Math.sqrt(plan.area*10000/Math.PI), res=128;
  const city:City={relief:site.relief,size:Math.max(800,r*5.2,(site.river?.width??0)+r*3),era:params.era,biome:site.biome,plan,res,
    ground:new Float32Array(res*res),water:[],river:null,wards:[],streets:[],bridges:[],wall:null,buildings:[],
    port:{piers:[],quays:[],lighthouse:null},fields:[],trees:[],stats:{placed:{},skipped:0}};
  const g=terrain(city,site,seed,r);
  const small=!site.roads?.length && (plan.layout==='linear' || params.population<800 && plan.layout!=='terraced');
  if(!small) districts(city,g,site,seed);
  const roads=small?lanes(city,g,seed,params.population):streets(city,g,seed,params.population,site.roads);
  bendStreets(city,g,seed);
  harbour(city,g,seed,edits);
  const rezone=populate(city,seed,roads??new Map());
  replay(city,edits,rezone);
  countryside(city,g,site,seed);
  return city;
}
