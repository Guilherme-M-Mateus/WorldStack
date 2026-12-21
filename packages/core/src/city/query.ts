import { kindName } from './catalog.js';
import { inside, nearest } from './geometry.js';
import type { Building, City, Point, Ward } from './types.js';

function index<T extends {polygon: Point[]}>(items: T[]) {
  const cells=new Map<number,T[]>();
  for (const item of items) {
    const xs=item.polygon.map(p=>Math.floor(p[0]/64)), ys=item.polygon.map(p=>Math.floor(p[1]/64));
    const right=Math.max(...xs), bottom=Math.max(...ys);
    for (let y=Math.min(...ys);y<=bottom;y++) for (let x=Math.min(...xs);x<=right;x++) {
      const key=y*65536+x;
      let list=cells.get(key);
      if (!list) cells.set(key,list=[]);
      list.push(item);
    }
  }
  return (x:number,y:number)=>cells.get(Math.floor(y/64)*65536+Math.floor(x/64))?.find(t=>inside([x,y],t.polygon));
}
function lookup<T extends Building | Ward>(items:(c:City)=>T[]) {
  const cache=new WeakMap<City,ReturnType<typeof index<T>>>();
  return (city:City,x:number,y:number)=>{
    let find=cache.get(city);
    if (!find) cache.set(city,find=index(items(city)));
    return find(x,y);
  };
}
export const buildingAt=lookup<Building>(c=>c.buildings);
export const wardAt=lookup<Ward>(c=>c.wards);
export const nearestWallPoint=(city:City,x:number,y:number)=>city.wall ? nearest([x,y],city.wall.line) : null;
export const cityName=(city:City,b:Building)=>b.name ?? kindName(b.kind,city.era ?? 'medieval');
