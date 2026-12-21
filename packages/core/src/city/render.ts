import { curtainWidth, edge } from './streets.js';
import { kindName, kindOf } from './catalog.js';
import { center, dist, mix, normal, sub } from './geometry.js';
import type { City, Era, Point } from './types.js';

export const cityTextureClasses=['land','wooded','arid','roof-thatch','roof-tile','roof-slate','roof-shingle',
  'ground-rich','ground-middle','ground-poor','paving-pavers','wall-stone','paving-cobble','paving-dirt','plaza','field-crop','field-pasture','orchard','garden','park',
  'cemetery','tree','green','water','shallows','sand','pier-wood','quay-stone','hull','sail','pennant','crane','beacon'] as const;

const tiles={'roof-tile':7,'roof-slate':6,'roof-shingle':6,'roof-thatch':7,planks:5,cobble:8,pavers:6,stone:5,gravel:10,dirt:24,dust:30};
export function cityTextureDefs(source:(name:string)=>string) {
  return '<defs>'+Object.entries(tiles).map(([name,size])=>{
    const id='ctex-'+name;
    const tile=`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${size}" height="${size}"><image href="${source(name)}" x="-.5" y="-.5" width="${size+1}" height="${size+1}"/></pattern>`;
    return tile+(name.startsWith('roof')?Array.from({length:8},(_,i)=>
      `<pattern id="${id}${i}" href="#${id}" patternTransform="rotate(${i*22.5})"/>`).join(''):'');
  }).join('')+'</defs>';
}
const grain='<defs><pattern id="ctex-wave" patternUnits="userSpaceOnUse" width="46" height="27"><path d="M2 7q5 2 12 0M22 18q6 2 16 0M19 21h7" fill="none" stroke="#fff9dc" opacity=".42"/></pattern>'+
  Array.from({length:8},(_,i)=>`<pattern id="ctex-furrow${i}" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(${i*22.5})"><path d="M0 3H6" stroke="#926b32" opacity=".28"/></pattern>`).join('')+'</defs>';
function axis(poly:Point[]) {
  let a=poly[0]!,z=a;
  poly.forEach((p,i)=>{ if(dist(p,poly.at(i-1)!)>dist(a,z)) { a=p; z=poly.at(i-1)!; } });
  return {a,z,turn:(8+Math.round(Math.atan2(z[1]-a[1],z[0]-a[0])*8/Math.PI))%8};
}
// The class lives on the parent so the second instance inherits only the grain.
function textured(id:string,cls:string,d:string,tile:string) {
  if(!d) return '';
  const hook=tile.startsWith('roof')?tile.slice(0,-1):tile==='stone'?'wall-stone':'';
  return `<g class="${cls}"><path id="${id}" class="face ${hook}" d="${d}"/></g><use href="#${id}" class="grain ${hook}" fill="url(#ctex-${tile}) none"/>`;
}

export const cityCss=`
.land{fill:#e9dfbc}.wooded{fill:#d7dab1}.arid{fill:#eed4a4}.natural .land{fill:#bdc692}.natural .wooded{fill:#94ad7e}.natural .arid{fill:#dbbe88}
.contour{fill:none;stroke:#806644;stroke-opacity:.55}.index{stroke:#66402c;stroke-opacity:.8}.shade{fill:#473520}.sun{fill:#fff6cd}
.hedge{fill:none;stroke:#727644;stroke-width:1.7}.track{fill:none;stroke:#fff0c8;stroke-width:2.6}
.garden{fill:#b3b97c;stroke:#778552;stroke-width:1.4}.steps{fill:none;stroke:#69543c;stroke-dasharray:.6 1.65}
.green{fill:#9cae70}.boat{fill:#ffedc9;stroke:#67452d;stroke-width:1}.curtain{stroke:#30241d}
.strips,.pasture,.orchard{stroke:#927647;stroke-width:.6;stroke-opacity:.45;fill:#d9bd7d}.pasture{fill:#cacb96}.orchard{fill:#adba84}
.natural .strips{fill:#c4aa65}.natural .pasture{fill:#9cab6d}
.water{fill:#a9c2c0;stroke:#537c83;stroke-width:1.5}.natural .water{fill:#4f7f92}
.tree{fill:#93a170;stroke:#53593b;stroke-width:.65}.natural .tree{fill:#57774c}
.park,.cemetery{fill:#afbc83}.cemetery{fill:#bbb69a}
.districts{display:none;opacity:.45;fill:#be9f68}.show-wards .districts{display:inline}
.rich,.government,.citadel{fill:#c490c2}.poor,.slum,.industry{fill:#876652}.market,.craft{fill:#dc8b56}.temple{fill:#d8b63e}.middle{fill:#e3c89c}.farm{fill:#abb974}.docks{fill:#5893ac}
.kerb,.paving,.deck,.curtain,.quay,.pier,.slipway,.gap{fill:none;stroke-linecap:round;stroke-linejoin:round}
.kerb,.curtain,.quay{stroke:#493c2d}.kerb{stroke-opacity:.6}.paving,.gap{stroke:#f6ebcf}.square{fill:#f6ebcf}
.deck,.pier,.slipway{stroke:#a67a4c}.deck{stroke-dasharray:1.8 .35}.slipway{stroke:#75553c;stroke-dasharray:2 1}
.roof,.tower,.gatehouse,.beacon{stroke:#3b3026;stroke-width:.8;stroke-linejoin:round;fill:#b48761}
.thatch{fill:#cfaa65}.timber{fill:#b47c55}.wattle{fill:#d5b68f}.brick{fill:#b56243}.stone{fill:#aaa092}.marble{fill:#ede2cc}
.natural .timber{fill:#895b42}.natural .stone{fill:#929497}
.house,.commerce,.craft,.food,.industry,.utility,.farm{stroke-width:.8}
.civic,.religious,.security,.military,.entertainment,.health,.learning,.port{stroke-width:1}
.notable{fill:#844933;stroke-width:1.35}.ridge{stroke:#47301f;fill:none;stroke-opacity:.64;stroke-width:.55}
.tower,.gatehouse,.beacon{fill:#e2c99e;stroke-width:4}.beacon{fill:#fff4bb}
.city-label{font-family:Georgia,serif;text-anchor:middle;fill:#3b3026;stroke:#f1e6c8;stroke-width:.2em;paint-order:stroke;stroke-linejoin:round}
.shallows{fill:#d7e6c6;opacity:.38}.sand{fill:#ebce99}.glint{stroke:#fff8d5;fill:none}
.ashlar,.joints,.planks,.rigging{fill:none;stroke:#493729;stroke-linejoin:round}.ashlar{stroke:#c8b698}
.joints{stroke-dasharray:.8 6;opacity:.6}.planks{stroke-dasharray:.5 1.5}.rigging{stroke-linecap:round}
.warehouse,.sail,.pennant,.crane{stroke:#493729;fill:#b36b49}.sail{fill:#fff6d8}.pennant{fill:#a83c27}.crane{fill:#d89f51}
.paving-dirt{fill:#e3c18e}.paving-cobble{fill:#f6ebcf}.main-road{fill:#fffbea}
.quay-stone{fill:#c8b698}.pier-wood,.wall-course{fill:#a67a4c}.kerb{stroke-opacity:.82}
.paved .paving-pavers{stroke:#fff9ef}.paved .paving-dirt{stroke:#bb956e}.paved .paving-cobble{stroke:#efe0bf}.paved .main-road{stroke:#fff8df}.country{stroke:#c49c69;stroke-linecap:round;fill:none}.ground-rich{fill:#f4e8cc}.ground-middle{fill:#dfcea8}.ground-poor{fill:#b59672}
.natural .ground-poor{fill:#947758}.natural .paved .paving-pavers{stroke:#fff9ef}.paved .paving-dirt{stroke:#bb956e}.paved .paving-cobble{stroke:#efe0bf}.paved .main-road{stroke:#fff8df}.country{stroke:#c49c69;stroke-linecap:round;fill:none}.ground-rich{fill:#e2d7b4}
.paving-pavers{fill:#fff6e3}.paving-gravel{fill:#d7b787}
.roof.affluent{fill:#68788a}.roof.affluent.brick{fill:#ac5140}.roof.humble{fill:#b08a55}.roof.humble.wattle{fill:#96704d}
.natural .roof.humble{fill:#89633e}.natural .roof.affluent{fill:#57667d}
.grain{opacity:.24}.grain.roof-slate,.grain.roof-tile,.grain.roof-shingle,.grain.roof-thatch{opacity:.52}
.tiles{fill:url(#ctex-roof-tile) none}.masonry{fill:url(#ctex-stone) none}.boards{fill:url(#ctex-planks) none}.district-name{font-variant:small-caps;letter-spacing:1.6px;font-weight:bold}
`;
const round=(v:number)=>Math.round(v*10)/10;
const xy=([x,y]:Point)=>round(x)+' '+round(y);
const path=(p:Point[],closed=false)=>p.length?'M'+p.map(xy).join(' ')+(closed?'Z':''):'';
// Short relative coordinates save space on the thousands of small roof faces.
function footprint(poly:Point[]) {
  let prev=poly[0]!, d='M'+xy(prev)+'l';
  for(let i=1;i<poly.length;i++) {
    const p=poly[i]!;
    d+=(i>1?' ':'')+round(round(p[0])-round(prev[0]))+' '+round(round(p[1])-round(prev[1]));
    prev=p;
  }
  return d+'Z';
}
const draw=(cls:string,d:string,width?:number)=>d?`<path class="${cls}"${width?' stroke-width="'+round(width)+'"':''} d="${d}"/>`:'';
const circle=(cls:string,[x,y]:Point,r:number)=>`<circle class="${cls}" cx="${round(x)}" cy="${round(y)}" r="${r}"/>`;
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
// Closed faces let a CSS pattern fill follow a bent street without filling its interior.
function ribbon(points:Point[],width:number) {
  let d='';
  for(let i=1;i<points.length;i++) {
    const a=points[i-1]!,b=points[i]!,n=normal(sub(b,a)),k=width/(2*dist(a,b));
    if(!Number.isFinite(k)) continue;
    const side=(p:Point,t:number):Point=>[p[0]+t*n[0],p[1]+t*n[1]];
    d+=path([side(a,k),side(b,k),side(b,-k),side(a,-k)],true);
  }
  return d;
}

function relief({ground:h,res:n,size,biome,relief}:City) {
  const scale=size/(n-1), interval=relief===2?(size>2000?20:10):5;
  const shades=new Map<number,string>();
  let shade='',contour='',index='';
  for(let i=0;relief && i<h.length-n;i++) {
    if(i%n===n-1) continue;
    const x=i%n*scale,y=Math.floor(i/n)*scale,z=h[i]!;
    const light=Math.round(7*Math.tanh((h[i+1]!+h[i+n]!-2*z)*2.8/scale));
    if(light) shades.set(light,(shades.get(light)??'')+path([[x,y],[x+scale+.25,y],[x+scale+.25,y+scale+.25],[x,y+scale+.25]],true));
    const points:Point[]=[[x,y],[x+scale,y],[x+scale,y+scale],[x,y+scale]];
    const values=[z,h[i+1]!,h[i+n+1]!,h[i+n]!];
    for(let level=Math.ceil(Math.min(...values)/interval)*interval;level<Math.max(...values);level+=interval) {
      const hits:Point[]=[];
      values.forEach((v,j)=>{
        const u=values.at(j-1)!;
        if((u>level)!==(v>level)) hits.push(mix(points.at(j-1)!,points[j]!, (level-u)/(v-u)));
      });
      if(level%(5*interval)) contour+=path(hits); else index+=path(hits);
    }
  }
  for(const [light,d] of shades) shade+='<g opacity="'+Math.abs(light)*.052+'">'+draw(light>0?'sun':'shade',d)+'</g>';
  if(shade) shade=`<filter id="city-shade" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${scale*.94}"/></filter><g filter="url(#city-shade)">${shade}</g>`;
  const tint=/forest/i.test(biome??'')?' wooded':/desert|Dunes/i.test(biome??'')?' arid':'';
  return draw('land'+tint,path([[0,0],[size,0],[size,size],[0,size]],true))+shade+draw('contour',contour,Math.min(1.4,size/1350))+draw('contour index',index,Math.min(3,size/620));
}

function glyph(p:Point,angle:number,scale:number,svg:string) {
  return `<g transform="translate(${xy(p)}) rotate(${round(angle*180/Math.PI)}) scale(${scale})">${svg}</g>`;
}

function vessel(type:string,era:Era) {
  const small=type==='boat', barge=type==='barge', war=type==='naval';
  const hull=barge?'M-14 -4H12L15 0 12 4H-14Z':'M-14 -4Q3 -8 17 0Q3 8 -14 4Z';
  let detail=draw('boat hull',hull)+draw('rigging','M-11 -4V4M-6 -5V5M0 -5V5M6 -4V4M11 -2V2');
  if(small || barge || type==='stocks') return detail;
  detail+=draw('rigging','M-17 0H22M-10 -4L10 4M-10 4L10 -4');
  const masts=war||era==='industrial'?[-10,-2,7]:era==='renaissance'?[-7,4]:[0];
  for(const x of masts) detail+=glyph([x,0],0,1,draw('sail','M-2 -7Q6 0 -2 7L-4 5Q0 0 -4 -5Z')+draw('rigging','M-3 -8V8'));
  if(war) detail+=draw('rigging','M-9 -7V7M-5 -7V7M0 -7V7M5 -6V6',1.6);
  return detail+draw('pennant','M-14 0L-21 -3L-20 1Z');
}

function waterfront(city:City,era:Era) {
  const {port,mole,plan}=city, {kind}=plan.port;
  const small=kind==='landing'||kind==='harbour', river=!!city.river && city.water.length===1;
  const angle=(a:Point,b:Point)=>Math.atan2(b[1]-a[1],b[0]-a[0]);
  const stone=(p:Point[],w:number)=>draw('quay',path(p),w+2)+draw('ashlar',path(p),w)+draw('quay-stone',ribbon(p,w))+draw('masonry',ribbon(p,w))+draw('joints',path(p),w);
  let svg='';
  for(const q of port.quays) {
    svg+=stone(q,5);
    for(let i=4;i<q.length-2;i+=17) svg+=glyph(q[i]!,angle(q[i-1]!,q[i]!),1,draw('pier-wood','M-2 0H2V5H-2Z')+draw('rigging','M-2 1H2M-2 3H2M-2 5H2'));
    if(!small) for(const i of [1,q.length-2]) svg+=glyph(q[i]!,angle(q[i-1]!,q[i]!),.69,
      circle('crane',[0,0],4)+draw('rigging','M-3 2L8 4L1 -3Z M8 4v3',1.5)+circle('crane',[8,7],1));
  }
  for(const shed of port.warehouses??[]) {
    const [a,b,c,d]=shed as [Point,Point,Point,Point];
    svg+=draw('warehouse roof-tile',path(shed,true))+draw('tiles',path(shed,true))+
      draw('rigging',path([mix(a,b,.5),mix(c,d,.5)]))+draw('rigging',path([mix(a,b,.2),mix(a,b,.8)]),2);
  }
  for(const arm of [mole,port.breakwater]) if(arm) svg+=stone(arm,13);
  for(const ship of port.ships??[]) svg+=glyph(ship.at,ship.angle,ship.scale,vessel(ship.kind,era));
  for(const line of city.slipways??[]) svg+=draw('quay',path(line),13)+draw('slipway',path(line),11)+
    glyph(center(line),angle(line[0]!,line[1]!),.9,vessel('stocks',era));
  port.piers.forEach((line)=>{
    const a=line[0]!,b=line[1]!,rot=angle(a,b);
    const w=small?3:river?4:6;
    svg+=draw('quay',path(line),w+1.6)+draw('pier-wood',ribbon(line,w))+draw('boards',ribbon(line,w))+draw('planks',path(line),w);
    if(kind==='landing') svg+=glyph(a,rot,1,draw('sand','M-9 -12Q-15 0 -8 14L0 12V-10Z')+
      glyph([-5,-5],.4,.33,vessel('boat',era))+glyph([-5,-10],.2,.27,vessel('boat',era))+
      draw('rigging','M-8 3H-2V12H-8ZM-6 3V12M-4 3V12M-8 6H-2M-8 9H-2'));
  });
  if(port.lighthouse) svg+=glyph(port.lighthouse,0,1.3,circle('beacon',[0,0],9)+
    draw('sail','M-6 4L-4 -12H4L6 4Z')+draw('pennant','M-6 -12L0 -19L6 -12ZM-5 -5L5 -9V-5L-5 -1Z')+
    draw('glint','M-8 -10L-17 -12M8 -10L17 -12M0 -22V-27',2));
  return svg;
}

export function renderCity(city:City,era:Era=city.era??'medieval') {
  const {size,port,wall}=city;
  let green='',wards='',buildings='',ridge='',fort='',labels='',kerb='',paving='';
  const ground={rich:'',poor:'',middle:''};
  const pavingByEdge=new Map<string,string>();
  const roofs=new Map<string,string>(), village=['thorp','hamlet','village'].includes(city.plan.tier);
  const links=new Map<string,number>(), adj=city.wards.map(():number[]=>[]);
  city.wards.forEach((w,i)=>{
    const d=path(w.polygon,true);
    const level=w.kind==='rich'?'rich':w.kind==='poor'||w.kind==='slum'?'poor':'middle';
    if(!village) ground[level]+=d;
    if(level!=='middle') w.polygon.forEach((p,j)=>pavingByEdge.set(edge(p,w.polygon.at(j-1)!),level==='poor'?'dirt':'pavers'));
    if(w.kind==='park'||w.kind==='cemetery') green+=draw(w.kind,d);
    if(w.kind==='park') {
      const c=center(w.polygon);
      for(const p of w.polygon) green+=circle('tree',mix(c,p,.62),3.5);
    }
    if(city.gardens) green+=draw('hedge',d);
    if(w.kind==='rich') {
      const c=center(w.polygon);
      green+=draw('garden',path(w.polygon.map(p=>mix(c,p,.78)),true));
      for(const p of w.polygon) green+=circle('tree',mix(c,p,.63),2.5);
      if(i%4===0) green+=circle('square',c,5)+circle('water',c,3);
    }
    wards+=draw(w.kind,d);
    if(!village) w.polygon.forEach((p,j)=>{
      const k=edge(p,w.polygon.at(j-1)!), other=links.get(k);
      if(other!==undefined && city.wards[other]!.kind===w.kind) {
        adj[i]!.push(other); adj[other]!.push(i);
      }
      links.set(k,i);
    });
  });
  const used:{p:Point;half:number;height:number}[]=[];
  function label(p:Point,name:string,district=false) {
    const font=Math.max(10,size/(district?80:111));
    const half=name.length*(font*.39+(district?1:0))+font*.45,height=font*.82;
    if(p[0]<half || p[0]+half>size || p[1]<font || p[1]+height>size ||
      used.some(q=>Math.abs(p[0]-q.p[0])<half+q.half && Math.abs(p[1]-q.p[1])<height+q.height)) return;
    used.push({p,half,height});
    labels+='<text class="city-label'+(district?' district-name':'')+'" x="'+round(p[0])+'" y="'+round(p[1])+'" font-size="'+round(font)+'">'+escape(name)+'</text>';
  }
  const seen=new Set<number>();
  if(!village) city.wards.forEach((w,i)=>{
    if(seen.has(i)) return;
    const queue=[i]; seen.add(i);
    for(const j of queue) for(const k of adj[j]!) if(!seen.has(k)) { seen.add(k); queue.push(k); }
    if(queue.length<Math.max(3,city.wards.length*.022)) return;
    const points=queue.map(j=>center(city.wards[j]!.polygon)), c=center(points);
    label(points.reduce((a,b)=>dist(c,a)<dist(c,b)?a:b),w.kind[0]!.toUpperCase()+w.kind.slice(1),true);
  });
  const named=new Set<string>();
  for(const b of city.buildings) {
    const k=kindOf(b.kind),poly=b.polygon,c=center(poly);
    if(b.kind==='park'||b.kind==='bowlingGreen') { green+=draw('park',path(poly,true)); continue; }
    const ward=city.wards[b.ward]?.kind;
    const level=ward==='rich'?' affluent':ward==='poor'||ward==='slum'?' humble':'';
    const {a,z,turn}=axis(poly);
    const covering=b.kind==='warehouse'||ward==='middle' && b.id%3===0?'tile':ward==='middle'?'shingle':b.material==='thatch'||b.material==='wattle'?'thatch':b.material==='timber'?'shingle':
      b.material==='stone'||b.material==='marble'?'slate':'tile';
    const cls='roof roof-'+covering+' '+b.material+' '+(k?.category??'house')+(k?.notable?' notable':level)+turn;
    roofs.set(cls,(roofs.get(cls)??'')+footprint(poly));
    if(b.kind==='house') {
      ridge+=path([mix(c,a,.58),mix(c,z,.58)]);
      // Show the lower roof of a lean-to along the back of a crowded house.
      if(level===' humble' && b.id%3===0) ridge+=path([mix(c,a,.3),mix(c,z,.3),mix(c,z,.78)]);
    }
    if(!village && b.kind==='lighthouse' && port.lighthouse) label([port.lighthouse[0],port.lighthouse[1]+size/50],b.name??kindName(b.kind,era));
    else if((village?['chapel','parish','mill','windmill','inn','greatTemple'].includes(b.kind):k?.notable) && (b.name || !named.has(b.kind))) {
      const count=used.length;
      label(c,b.name??kindName(b.kind,era));
      if(used.length>count) named.add(b.kind);
    }
  }
  let id=0;
  for(const [key,d] of roofs) {
    const cls=key.slice(0,-1);
    buildings+=textured('b'+id++,cls,d,cls.split(' ')[1]+key.slice(-1));
  }
  const surfaces=new Map<string,{width:number;cls:string;line:string;face:string}>();
  for(const s of city.streets) {
    const tile=pavingByEdge.get(edge(s.points[0]!,s.points.at(-1)!))??(s.kind==='road'?'gravel':'cobble');
    const cls='paving-'+tile+(s.kind==='arterial'?' main-road':'');
    const key=s.width+cls;
    const group=surfaces.get(key)??{width:s.width,cls,line:'',face:''};
    if(s.kind==='road'||s.points.at(-1)!.some(v=>Math.min(v,size-v)<.01)) {
      for(let j=1;j<s.points.length;j++) {
        const a=s.points[j-1]!,b=s.points[j]!,t=Math.min(1,Math.min(...a,...a.map(v=>size-v))/(size*.27));
        const w=s.width*(.29+.71*t),d=path([a,b]);
        paving+='<g opacity="'+round(.34+t*.66)+'">'+draw('country',d,w)+
          '<path fill="none" stroke="url(#ctex-gravel) none" stroke-width="'+round(w)+'" d="'+d+'"/></g>';
      }
      continue;
    }
    group.line+=path(s.points);
    if(s.points.length===2) group.face+=ribbon(s.points,s.width);
    surfaces.set(key,group);
  }
  for(const {width,cls,line,face} of [...surfaces.values()].sort((a,b)=>a.width-b.width)) {
    if(!line) continue;
    const ref='s'+id++,tile=cls.split(' ')[0]!.slice(7);
    kerb+=`<g class="kerb" stroke-width="${width+(cls.includes('main-road')?2.8:1.25)}"><path id="${ref}" d="${line}"/></g>`;
    paving+=draw(cls,face)+`<g class="paved" fill="none" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"><use href="#${ref}" class="${cls}" style="fill:none"/><use href="#${ref}" opacity=".42" stroke="url(#ctex-${tile}) none"/></g>`;
  }
  if(wall) {
    const width=curtainWidth(size);
    fort=draw('gap',path(wall.line),width+6)+draw('curtain',path(wall.line),width)+textured('course','wall-course wall-stone',ribbon(wall.line,width*.35),'stone');
    const c=center(wall.line);
    for(const p of wall.towers) {
      if(wall.kind!=='bastion') { fort+=circle('tower wall-stone',p,width*.85)+circle('masonry',p,width*.85); continue; }
      const d=sub(p,c), v=normal(d), len=dist(p,c)||1;
      const at=(a:number,b:number):Point=>[p[0]+(a*d[0]+b*v[0])/len,p[1]+(a*d[1]+b*v[1])/len];
      const t=Math.max(1,width/11);
      fort+=textured('tower'+id++,'tower wall-stone',path([at(-5*t,-7*t),at(7*t,-10*t),at(17*t,0),at(7*t,10*t),at(-5*t,7*t)],true),'stone');
    }
    for(const p of wall.gates) {
      let a=wall.line[0]!,b=a,best=Infinity;
      wall.line.forEach((q,i)=>{
        const prev=wall.line.at(i-1)!,err=dist(q,p)+dist(prev,p)-dist(q,prev);
        if(err<best && dist(q,prev)>1) { best=err; a=prev; b=q; }
      });
      const ends=[-1,1].map(t=>mix(p,[p[0]+b[0]-a[0],p[1]+b[1]-a[1]],t*7/(dist(a,b)||1)));
      fort+=draw('gap',path(ends),width+2)+ends.map(q=>circle('gatehouse wall-stone',q,4)).join('');
    }
  }
  if(wall && port.quays.length) {
    // The waterfront replaces the curtain along the working harbour.
    const opening=port.quays.map(q=>'<path d="'+path(q)+'" fill="none" stroke="black" stroke-width="65"/>').join('');
    fort=`<mask id="harbour"><rect width="${size}" height="${size}" fill="white"/>${opening}</mask><g mask="url(#harbour)">${fort}</g>`;
  }
  let fields='';
  for(const f of city.fields) {
    const d=path(f.polygon,true);
    fields+=f.kind==='strips'?textured('f'+id++,'strips field-crop',d,'furrow'+axis(f.polygon).turn):draw(f.kind+(f.kind==='pasture'?' field-pasture':''),d);
    if(f.kind!=='strips'||era==='renaissance'||era==='industrial') fields+=draw('hedge',d);
    if(f.kind==='orchard') for(const p of f.polygon) fields+=circle('tree',mix(center(f.polygon),p,.61),3.4);
  }
  if(city.relief && fields) fields='<g opacity=".73">'+fields+'</g>';
  for(const garden of city.gardens??[]) fields+=draw('garden',path(garden,true));
  for(const track of city.tracks??[]) fields+=draw('track',path(track));
  let shallows='';
  for(const band of city.shallows??[]) {
    shallows+=draw('shallows',path(band,true));
    for(let i=2;i<band.length/2;i+=2) {
      const t=.28+.18*Math.sin(i);
      const at=(j:number)=>mix(band[j]!,band.at(-1-j)!,t);
      shallows+=draw('glint',path([at(i),mix(at(i),at(i-1),.6)]),1.25);
    }
  }
  if(city.gardens) green+=draw('green',city.squares?.map(p=>path(p,true)).join('')??'');
  return {
    ground:grain+relief(city),
    fields,
    water:city.water.map(p=>textured('w'+id++,'water',path(p,true),'wave')).join('')+shallows,
    green:Object.entries(ground).map(([k,d])=>textured('g'+k,'ground-'+k,d,k==='poor'?'dirt':'dust')).join('')+green+city.trees.map(p=>circle('tree',p,3.5)).join(''),
    wards:'<g class="districts">'+wards+'</g>',
    streets:kerb+paving+draw('steps',(city.stairs??[]).map(p=>path(p)).join(''),3)+textured('plaza','square plaza',city.gardens?'':city.squares?.map(p=>path(p,true)).join('')??'','pavers'),
    bridges:city.bridges.map(b=>draw('quay',path(b.points),b.width+2)+draw('pier-wood',ribbon(b.points,b.width))+draw('boards',ribbon(b.points,b.width))+draw('planks',path(b.points),b.width)).join(''),
    buildings:buildings+draw('ridge',ridge),wall:fort,
    port:waterfront(city,era),
    labels,
  };
}
export type CityLayers=ReturnType<typeof renderCity>;
