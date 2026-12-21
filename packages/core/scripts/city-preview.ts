import { execFileSync } from 'node:child_process';
import { unlinkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// Node's type stripping needs the source extension for local NodeNext imports.
registerHooks({resolve(specifier,context,next) {
  if(specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.endsWith('.ts'))
    return next(specifier.slice(0,-3)+'.ts',context);
  return next(specifier,context);
}});
const {defaultParams,defaultSite,generateCity,renderCity,cityCss,cityTextureDefs}=await import('../src/city/index.ts');
const defs=cityTextureDefs(name=>'data:image/webp;base64,'+readFileSync(new URL(`../../ui/src/city-art/${name}.webp`,import.meta.url)).toString('base64'));
const dir='/tmp/city-preview';
mkdirSync(dir,{recursive:true});
// librsvg needs PNG data and SVG 1.1 references. Keep the saved SVG identical to the app.
const temp=dir+'/raster';
const rasterDefs=cityTextureDefs(name=>{
  execFileSync('magick',[new URL(`../../ui/src/city-art/${name}.webp`,import.meta.url).pathname,temp+'.png'],{stdio:'inherit'});
  return 'data:image/png;base64,'+readFileSync(temp+'.png').toString('base64');
});
unlinkSync(temp+'.png');
const files:string[]=[];
for(const [name,n] of [['village',300],['town',5000],['port',40000],['mountain',3000],['hamlet',120],['industrial',60000],['crossroads',4000],['harbour',12000],['river-trade',30000]] as const) {
  const params=defaultParams(n),site=defaultSite();
  if(name==='river-trade') { site.river={angle:1.2,width:70,offset:0}; params.economy.trade=8; }
  else if(name==='mountain') { site.relief=2; site.slope=8; site.downhill=.6; params.layout='terraced'; }
  else if(name==='port'||name==='harbour') { site.coast={angle:.25,offset:.46,kind:'sea'}; params.era='renaissance'; params.economy.trade=8; }
  else if(name==='crossroads') site.roads=[0,140,250].map(deg=>({kind:'road',angle:deg*Math.PI/180}));
  else if(name==='hamlet') site.biome='Temperate forest';
  else if(name==='industrial') { params.era='industrial'; params.layout='grid'; site.river={angle:.8,width:70,offset:.12}; }
  else { params.layout='organic'; site.river={angle:1.2,width:n===300?17:35,offset:.12}; }
  const city=generateCity(42,params,site);
  const layers=renderCity(city,params.era);
  const svg=(box:string,labels=true)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"><style>${cityCss}</style>${defs}${Object.values({...layers,labels:labels?layers.labels:''}).join('')}</svg>`;
  function render(file:string,box:string,full=false) {
    const source=svg(box,full);
    if(full) writeFileSync(dir+'/'+file+'.svg',source);
    const input=source.replace(defs,rasterDefs).replace('<svg ','<svg xmlns:xlink="http://www.w3.org/1999/xlink" ').replaceAll(' href=',' xlink:href=');
    writeFileSync(temp+'.svg',input);
    execFileSync('rsvg-convert',['-w','1800','-o',dir+'/'+file+'.png',temp+'.svg'],{stdio:'inherit'});
  }
  render(name,`0 0 ${city.size} ${city.size}`,true);
  const zoom=(file:string,[x,y]:number[],span:number)=>render('zoom-'+file,`${x-span/2} ${y-span/2} ${span} ${span}`);
  if(name==='river-trade') {
    zoom('river-trade-port',city.bridges[0]!.points[0]!,350);
    for(const kind of ['rich','poor']) {
      const blocks=city.wards.filter(w=>w.kind===kind);
      const centres=blocks.map(w=>w.polygon.reduce(([x,y],[a,b])=>[x+a/w.polygon.length,y+b/w.polygon.length],[0,0]));
      const density=([x,y]:number[])=>centres.filter(([a,b])=>Math.hypot(a-x,b-y)<90).length;
      zoom(kind,centres.sort((a,b)=>density(b)-density(a))[0]!,165);
    }
  }
  if(name==='harbour') zoom(name,city.port.quays[0]![Math.floor(city.port.quays[0]!.length/2)]!,680);
  files.push(dir+'/'+name+'.png');
}

unlinkSync(temp+'.svg');
execFileSync('magick',['montage',...files,'-tile','3x3','-geometry','640x640+3+3',dir+'/sheet.jpg'],{stdio:'inherit'});
