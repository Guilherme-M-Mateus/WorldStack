import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as C from '@worldstack/core';
import { biomes } from '@worldstack/core/geo';

export function choice<T extends string>(label: string, value: T, options: readonly T[], set: (v: T) => void, display = (s: T): string => s) {
  return <label>{label}<select aria-label={label} value={value} onChange={e => set(e.target.value as T)}>
    {options.map(k => <option key={k} value={k}>{display(k)}</option>)}
  </select></label>;
}
function number(label: string, value: number, set: (v: number) => void, min = 0, max = 500000) {
  return <label>{label}<input aria-label={label} type="number" step="any" min={min} max={max} required
    value={Number.isFinite(value) ? +value.toFixed(6) : ''} onChange={e => set(e.target.valueAsNumber)} /></label>;
}
function slider(label: string, value: number, set: (v: number) => void, min = 0) {
  return <label>{label} · {value}<input aria-label={label} type="range" min={min} max={10} value={value} onChange={e => set(+e.target.value)} /></label>;
}
const title = (k: string) => k[0]!.toUpperCase() + k.slice(1);
const directions = ['East','Southeast','South','Southwest','West','Northwest','North','Northeast'];
const compass = (angle:number) => (Math.round(angle * 4 / Math.PI) % 8 + 8) % 8;
function SiteFields({ site, set }: { site: C.Site; set: (s: C.Site) => void }) {
  const { river, coast, ...land } = site;
  const direction = (label: string, angle: number, change: (v: number) => void) =>
    choice(label, directions[compass(angle)]!, directions, v => change(directions.indexOf(v) * Math.PI / 4));
  const roads = site.roads ?? [];
  const update = (i:number, road?:typeof roads[number]) => {
    const next = roads.slice();
    next.splice(i,1,...(road ? [road] : []));
    set({...site,roads:next});
  };
  const relief = ['Flat','Hills','Mountain'];
  return <fieldset><legend>Site</legend>
    {choice('Terrain', relief[site.relief]!, relief, v => set({...site, relief: relief.indexOf(v) as C.Site['relief']}))}
    {choice('Biome', site.biome, biomes.map(b => b.name), biome => set({...site, biome}))}
    {choice('River', river ? river.offset ? 'Along' : 'Through' : 'None', ['None','Through','Along'], v =>
      set(v === 'None' ? {...land,...(coast && {coast})} : {...site, river:{angle:0,width:20,...river,offset:v === 'Along' ? .6 : 0}}))}
    {river && direction('Flow', river.angle, angle => set({...site, river:{...river,angle}}))}
    {choice('Coast', coast?.kind ?? 'none', ['none','sea','lake'] as const, kind =>
      set(kind === 'none' ? {...land,...(river && {river})} : {...site, coast:{angle:0,offset:.5,...coast,kind}}))}
    {coast && direction('Water direction', coast.angle, angle => set({...site, coast:{...coast,angle}}))}
    {roads.map((r,i) => <div key={i} className="city-value">
      {direction('Direction', r.angle, angle => update(i,{...r,angle}))}
      {choice('Kind',r.kind,['road','track'] as const,kind => update(i,{...r,kind}))}
      <button type="button" onClick={() => update(i)}>Remove</button>
    </div>)}
    <button type="button" disabled={roads.length >= 8} onClick={() => update(roads.length,{angle:0,kind:'road'})}>Add road</button>
  </fieldset>;
}

type Props = {
  notice?:string; initialName?:string; population?:number; reread?:()=>Promise<C.Site>;
  params?: C.CityParams; site: C.Site; manual?: boolean; close: () => void;
  save: (params: C.CityParams, site: C.Site, reseed: boolean, name: string, image: boolean) => Promise<void>;
};
export function CityForm({notice,initialName = '',population,reread,params, site: initial, manual, close, save}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current!.showModal(); }, []);
  const [p, set] = useState(params ?? {...C.defaultParams(),...(population !== undefined && {population})}), [site, setSite] = useState(initial);
  const [advanced, tab] = useState(false), [image, mode] = useState(false), [name, rename] = useState(initialName);
  const [busy, wait] = useState(false), [error, report] = useState('');
  const o = p.overrides;
  const derived = C.planCity({...p, overrides:{}}, site), plan = C.planCity(p, site);
  function override(key: keyof C.CityPlan, value?: unknown) {
    const overrides = {...o};
    if (value === undefined) delete overrides[key];
    else Object.assign(overrides, {[key]:value});
    set({...p, overrides});
  }
  function row(input: ReactNode, reset?: () => void) {
    return <div className="city-value">{input}{reset && <button type="button" title="Reset override" onClick={reset}>↺</button>}</div>;
  }
  function field(key: keyof C.CityPlan, input: ReactNode) {
    return row(input, key in o ? () => override(key) : undefined);
  }
  function group(key: 'wall'|'port'|'classes'|'materials'|'districts', keys = Object.keys(plan[key])) {
    const share = key !== 'wall' && key !== 'port';
    const values: Record<string, string|number|boolean> = plan[key], defaults: typeof values = derived[key];
    return <fieldset key={key}><legend>{title(key)}{share && ' (%)'}</legend>
      {keys.map(k => {
        const value = values[k] ?? 0, base = defaults[k] ?? 0;
        const change = (v: unknown) => {
          const next = {...values, [k]:v};
          override(key, keys.every(id => (next[id] ?? 0) === (defaults[id] ?? 0)) ? undefined : next);
        };
        const options = k === 'material' ? C.materials : key === 'wall' ? C.wallKinds : C.portKinds;
        const factor = share || k === 'enclose' ? 100 : 1;
        return <div key={k}>{row(typeof value === 'string' ? choice(title(k),value,options,change)
          : typeof value === 'boolean' ? <label>{title(k)}<input type="checkbox" checked={value} onChange={e => change(e.target.checked)} /></label>
          : number(title(k) + (k === 'enclose' ? ' %' : ''), value * factor, n => change(n / factor), 0, factor === 100 ? 100 : 100000),
          key in o && value !== base ? () => change(base) : undefined)}</div>;
      })}
    </fieldset>;
  }
  const badShare = (['classes','districts','materials'] as const).find(k =>
    Math.abs(Object.values(plan[k]).reduce((a,b) => a+b,0)-1) > 1e-6);
  const problem = image ? (Number.isInteger(p.population) && p.population >= 20 && p.population <= 500000 ? '' : 'Enter a whole population from 20 to 500,000.') : !C.isSite(site) ? 'Invalid site.' : badShare ? title(badShare)+' must total 100%.'
    : !C.isCityParams(p) ? 'Check population (20–500,000), whole numbers and advanced limits.' : '';
  return <dialog className="city-form" ref={dialog} onCancel={e => busy ? e.preventDefault() : close()}>
    <form onSubmit={e => {
      e.preventDefault();
      if (busy || problem || (!params && !name.trim())) return;
      wait(true);
      const reseed = (e.nativeEvent as SubmitEvent).submitter?.id === 'new-seed';
      void save(p,site,reseed,name.trim(),image).catch(err => { report(String(err)); wait(false); });
    }}>
      <h2>{params ? 'City data' : 'Place city'}</h2>
      {!params && <><label>Name<input autoFocus required maxLength={100} value={name} onChange={e => rename(e.target.value)} /></label>
        <div className="row">{['Generate','Image'].map((v,i) => <label key={v}><input type="radio" name="mode" checked={image === !!i} onChange={() => mode(!!i)} />{v}</label>)}</div></>}
      {notice && <p>{notice}</p>}
      {image && number('Population',p.population,population => set({...p,population}),20)}
      {!image && <>
        <div className="row">{['Basic','Advanced'].map((v,i) => <button key={v} type="button" aria-pressed={advanced === !!i} onClick={() => tab(!!i)}>{v}</button>)}</div>
        <p>{plan.tier} · {plan.area.toFixed(1)} ha · {plan.households} households · {plan.wall.kind} wall · {plan.wall.gates} gates · {plan.port.kind === 'none' ? 'no port' : plan.port.kind} · exports {plan.exports.slice(0,3).join(', ') || 'none'}</p>
        <p>{site.biome} · {site.roads?.length ? site.roads.length + (site.roads.length === 1 ? ' road: ' : ' roads: ') +
          site.roads.map(r => ['E','SE','S','SW','W','NW','N','NE'][compass(r.angle)]).join(', ') : 'No roads'}</p>
        {reread && <button type="button" disabled={busy} onClick={async () => {
          wait(true); report('');
          try { setSite(await reread()); } catch (e) { report(String(e)); } finally { wait(false); }
        }}>Re-read site from world map</button>}
        <div className="city-scroll">
          {!advanced ? <>
            {number('Population',p.population,population => set({...p,population}),20)}
            {choice('Era',p.era,C.eras,era => set({...p,era}))}
            {slider('Wealth',p.wealth,wealth => set({...p,wealth}),1)}
            {slider('Defense',p.defense,defense => set({...p,defense}))}
            {choice('Layout',p.layout,C.layouts,layout => set({...p,layout}))}
            {choice('Style',p.style,C.styles,style => set({...p,style}))}
            <fieldset><legend>Economy</legend><div className="city-economy">{C.economies.map(k => <div key={k}>
              {slider(title(k),p.economy[k],v => set({...p,economy:{...p.economy,[k]:v}}))}</div>)}</div></fieldset>
          </> : <>
            {number('Notables',p.notables,notables => set({...p,notables}),0,100)}
            {field('tier',choice('Tier',plan.tier,C.tiers,v => override('tier',v)))}
            {field('layout',choice('Layout',plan.layout,C.layouts.slice(1),v => override('layout',v)))}
            {(['area','density','householdSize','households'] as const).map(k => <div key={k}>{field(k,number(title(k),plan[k],v => override(k,v)))}</div>)}
            {group('wall')}{group('port')}{group('classes', [...C.classes])}{group('districts',[...C.wardKinds])}{group('materials',[...C.materials])}
            {(['exports','imports'] as const).map(k => <div key={k}>{field(k,<label>{title(k)}
              <select multiple value={plan[k]} onChange={e => override(k,Array.from(e.target.selectedOptions,x => x.value))}>
                {C.goods.map(g => <option key={g.key} value={g.key}>{g.name}</option>)}</select></label>)}</div>)}
            <h3>Building counts</h3>
            {C.categories.filter(c => c !== 'house').map(c => <details key={c}><summary>{title(c)}</summary>
              {C.catalog.filter(b => b.category === c).map(({key}) => <div key={key}>
                {row(number(C.kindName(key,p.era),plan.counts[key] ?? 0,v => override('counts',{...o.counts,[key]:v}),0,10000),
                  o.counts && key in o.counts ? () => { const counts = {...o.counts}; delete counts[key]; override('counts',Object.keys(counts).length ? counts : undefined); } : undefined)}
              </div>)}</details>)}
          </>}
          {(manual || advanced) && <SiteFields site={site} set={setSite} />}
        </div>
      </>}
      {(problem || error) && <p role="alert">{problem || error}</p>}
      <div className="row"><button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy || !!problem}>{params ? 'Apply & regenerate' : 'Create'}</button>
        {params && <button id="new-seed" disabled={busy || !!problem}>New seed</button>}</div>
    </form>
  </dialog>;
}
