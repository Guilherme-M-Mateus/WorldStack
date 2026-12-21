import type { Point } from './types.js';

export const dist = (a: Point, b: Point) => Math.hypot(a[0]-b[0], a[1]-b[1]);
export const mix = (a: Point, b: Point, t: number): Point => [a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])];
export const dot = (a: Point, b: Point) => a[0]*b[0]+a[1]*b[1];
export const sub = (a: Point, b: Point): Point => [a[0]-b[0], a[1]-b[1]];
export const unit = (a: number): Point => [Math.cos(a), Math.sin(a)];
export const normal = ([x,y]: Point): Point => [-y,x];
export function center(p: Point[]): Point {
  let x=0,y=0;
  for (const a of p) { x+=a[0]; y+=a[1]; }
  return [x/p.length,y/p.length];
}
export function area(p: Point[]) {
  let sum=0, b=p.at(-1)!;
  for (const a of p) { sum+=b[0]*a[1]-a[0]*b[1]; b=a; }
  return Math.abs(sum)/2;
}
export function project(p: Point, a: Point, b: Point) {
  const d=sub(b,a);
  return mix(a,b,Math.max(0,Math.min(1,dot(sub(p,a),d)/(dot(d,d)||1))));
}
export function nearest(p: Point, line: Point[], closed=false) {
  let q=line[0]!, best=Infinity;
  for (let i=closed?0:1;i<line.length;i++) {
    const a=project(p,line.at(i-1)!,line[i]!), d=dist(a,p);
    if (d<best) { best=d; q=a; }
  }
  return q;
}
export function inside([x,y]: Point, poly: Point[]) {
  let hit=false,b=poly.at(-1)!;
  for (const a of poly) {
    if ((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) hit=!hit;
    b=a;
  }
  return hit;
}
export function clip(poly: Point[], value: (p: Point)=>number) {
  const out: Point[]=[];
  if (!poly.length) return out;
  let b=poly.at(-1)!, v=value(b);
  for (const a of poly) {
    const u=value(a);
    if ((u>=0)!==(v>=0)) out.push(mix(b,a,v/(v-u)));
    if (u>=0) out.push(a);
    b=a; v=u;
  }
  return out;
}
export function crossing(a: Point,b: Point,c: Point,d: Point) {
  const n=normal(sub(b,a)), m=normal(sub(d,c));
  const u=dot(n,sub(c,a)), v=dot(n,sub(d,a));
  if (u*v>0 || u===v || dot(m,sub(a,c))*dot(m,sub(b,c))>0) return;
  return mix(c,d,u/(u-v));
}
export function overlaps(poly: Point[], line: Point[], radius=0) {
  if (inside(line[0]!,poly) || (!radius && inside(poly[0]!,line))) return true;
  for (let i=radius?1:0;i<line.length;i++) {
    const a=line.at(i-1)!, b=line[i]!;
    let c=poly.at(-1)!;
    for (const d of poly) {
      if (crossing(a,b,c,d) || dist(project(c,a,b),c)<=radius ||
        dist(project(a,c,d),a)<=radius || dist(project(b,c,d),b)<=radius) return true;
      c=d;
    }
  }
  return false;
}
