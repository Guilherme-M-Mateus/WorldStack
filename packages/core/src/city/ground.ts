import { rng } from '../geo/types.js';
import { clip, dot, normal, sub, unit } from './geometry.js';
import type { City, Point, Site } from './types.js';

export function terrain(city:City,site:Site,seed:number,r:number) {
  const {size:s,res,ground}=city, mid:Point=[s/2,s/2], random=rng(seed);
  const phase=random()*6, twist=random()*6, step=s/80;
  function shore(angle:number,offset:number,width:number) {
    const axis=unit(angle), across=normal(axis);
    const along=(p:Point)=>dot(sub(p,mid),axis);
    const lateral=(p:Point)=>dot(sub(p,mid),across);
    const heights=Array.from({length:161},(_,i)=>{
      const t=(i-80)*step/r;
      return offset*r+r*(.094*(Math.sin(t*3+phase)-Math.sin(phase))+.023*Math.sin(t*8+twist)+
        (width?0:.012*(random()-.5)));
    });
    function height(t:number) {
      const k=Math.max(0,Math.min(159.999,t/step+80)), i=Math.floor(k);
      return heights[i]!+(k-i)*(heights[i+1]!-heights[i]!);
    }
    function point(t:number,side=0):Point {
      const h=height(t)+side;
      return [mid[0]+axis[0]*t+across[0]*h,mid[1]+axis[1]*t+across[1]*h];
    }
    const line=(side:number)=>heights.map((_,i)=>point((i-80)*step,side));
    const distance=(p:Point)=>lateral(p)-height(along(p));
    // A supporting line over the block keeps lots convex even around bends.
    function land(poly:Point[],sign:number,setback=0) {
      if (!poly.length) return poly;
      const ts=poly.map(along), a=Math.min(...ts), b=Math.max(...ts);
      const slope=(height(b)-height(a))/(b-a||1);
      const base=(t:number)=>height(a)+slope*(t-a);
      let margin=0;
      for(let i=Math.ceil(a/step);i*step<b;i++) margin=Math.max(margin,sign*(height(i*step)-base(i*step)));
      return clip(poly,p=>sign*(lateral(p)-base(along(p)))-margin-width/2-setback);
    }
    return {point,line,distance,land,along,width};
  }
  const river=site.river && shore(site.river.angle,site.river.offset,site.river.width);
  const coast=site.coast && shore(site.coast.angle-Math.PI/2,site.coast.offset,0);
  function frame(poly:Point[]) {
    for (const i of [0,1] as const) poly=clip(clip(poly,p=>p[i]),p=>s-p[i]);
    return poly;
  }
  if (coast) city.water.push(frame([...coast.line(0),coast.point(s,2*s),coast.point(-s,2*s)]));
  if (river) {
    city.water.push(frame([...river.line(-river.width/2),...river.line(river.width/2).reverse()]));
    city.river=river.line(0).filter(p=>p.every(v=>v>=0 && v<=s));
    for (const end of [0,-1]) {
      const p=city.river.at(end);
      if (!p) continue;
      let a=river.along(p),b=end?s:-s;
      for(let i=0;i<40;i++) {
        const t=(a+b)/2;
        if (river.point(t).every(v=>v>=0 && v<=s)) a=t; else b=t;
      }
      city.river[end?city.river.length-1:0]=river.point(a);
    }
  }
  const dry=(p:Point)=>Math.min(coast?-coast.distance(p):Infinity,river?Math.abs(river.distance(p))-river.width/2:Infinity);
  const downhill=unit(site.downhill), slope=Math.tan(site.slope*Math.PI/180);
  let core=coast?.point(0,-r*.23) ?? river?.point(0,-river.width/2-r*.09) ?? mid;
  const terraces=city.plan.layout==='terraced'||city.plan.layout==='organic' && site.relief>0;
  const shoreLine=river??coast;
  // A distorted radial coordinate shared by the height map and the terrace survey.
  const radius=(t:number)=>1+.12*Math.cos(2*t+phase)+.055*Math.sin(3*t+twist)+.025*Math.cos(5*t);
  const grade=(site.relief===2?.32:.13)+slope*.35;
  if(terraces && !shoreLine) core=[mid[0]-downhill[0]*r*.18,mid[1]-downhill[1]*r*.18];
  for(let i=0;i<ground.length;i++) {
    const p:Point=[i%res*s/(res-1),Math.floor(i/res)*s/(res-1)], d=sub(p,mid);
    const x=d[0]/s*13,y=d[1]/s*13;
    const noise=.6*Math.sin(x+phase)*Math.cos(y+twist)+.27*Math.sin(2*x+y+phase)+.13*Math.cos(x*3-y*4+twist);
    const [dx,dy]=sub(p,core);
    const run=shoreLine?Math.abs(shoreLine.distance(p))-shoreLine.width/2:
      r-Math.hypot(dx,dy)/radius(Math.atan2(dy,dx));
    const h=terraces?site.elevation+grade*run+Math.min(1,Math.max(0,Math.abs(run)/r-1))*grade*r*.69*noise:
      site.elevation-slope*dot(d,downhill)+[3,40,180][site.relief]!*noise;
    ground[i]=h+Math.min(0,dry(p)*.25);
  }
  const cell=(x:number)=>Math.min(res-1.00001,Math.max(0,x*(res-1)/s));
  function elevation([x,y]:Point) {
    const u=cell(x),v=cell(y),i=Math.floor(v)*res+Math.floor(u);
    const row=(k:number)=>ground[k]!+(u%1)*(ground[k+1]!-ground[k]!);
    return row(i)*(1-v%1)+row(i+res)*(v%1);
  }
  return {terraces,radius,river,coast,core,dry,elevation,r};
}
export type Terrain=ReturnType<typeof terrain>;
