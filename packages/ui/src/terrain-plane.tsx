import type { Doc } from 'yjs';
import * as C from '@worldstack/core';
import type { Context } from './workspace.js';

function nameInput(label: string, value: string, save: (name: string) => void, max = 40) {
  return <input key={value} aria-label={label} defaultValue={value} required maxLength={max} onBlur={({ target }) => {
    if (!target.value.trim()) target.value = value;
    if (target.value !== value) save(target.value);
  }} />;
}

function numberInput(label: string, value: number, min: number, max: number, save: (n: number) => void) {
  return <input key={label + value} aria-label={label} type="number" step="any" min={min} max={max} required defaultValue={value}
    onBlur={({ target }) => {
      if (!target.validity.valid) target.value = String(value);
      if (+target.value !== value) save(+target.value);
    }} />;
}

export function WorldRules({ ctx, doc, plane }: { ctx: Context; doc: Doc; plane: C.Plane }) {
  const data = doc.getMap('map');
  function change(patch: Partial<C.Plane>, climate?: C.Climate) {
    const next = { ...plane, ...patch };
    if (!ctx.can() || !C.isPlane(next)) return;
    doc.transact(() => {
      data.set('plane', next);
      if (climate) data.set('climate', climate);
    });
  }
  return <details className="world-rules">
    <summary>World rules</summary>
    <label>Preset
      <select aria-label="Preset" value="" onChange={(e) => {
        const preset = C.planePresets.find((p) => p.plane.name === e.target.value);
        if (preset) change(preset.plane, preset.climate);
      }}>
        <option value="" disabled>Apply preset…</option>
        {C.planePresets.map(({ plane }) => <option key={plane.name}>{plane.name}</option>)}
      </select>
    </label>
    <label>Plane{nameInput('Plane name', plane.name, (name) => change({ name }), 60)}</label>
    {(['sea', 'lake', 'river'] as const).map((k) => {
      const color = `${k}Color` as const, label = k[0]!.toUpperCase() + k.slice(1);
      return <div key={k} className="row">
        <span>{label}</span>
        {k !== 'river' && nameInput(label + ' name', plane[k], (name) => change({ [k]: name }))}
        <input aria-label={label + ' colour'} type="color" value={plane[color]} onChange={(e) => change({ [color]: e.target.value })} />
      </div>;
    })}
    {(['seasons', 'rivers', 'landmarks'] as const).map((k) => {
      const label = k[0]!.toUpperCase() + k.slice(1);
      return <label key={k}>{label} {plane[k]}%
        <input aria-label={label} type="range" min={0} max={k === 'seasons' ? 300 : 400} value={plane[k]} onChange={(e) => change({ [k]: +e.target.value })} />
      </label>;
    })}
    <details>
      <summary>Built-in biomes</summary>
      {C.biomes.map((b, biome) => {
        const look = plane.looks.find((l) => l.biome === biome), name = look?.name ?? b.name, color = look?.color ?? b.color;
        function update(n: string, c: string) {
          const looks = plane.looks.filter((l) => l.biome !== biome);
          if (n !== b.name || c !== b.color) looks.push({ biome, name: n, color: c });
          change({ looks });
        }
        return <div key={biome} className="row" title={b.name}>
          {nameInput(b.name + ' name', name, (n) => update(n, color))}
          <input type="color" aria-label={b.name + ' colour'} value={color} onChange={(e) => update(name, e.target.value)} />
        </div>;
      })}
    </details>
    <strong>Custom biomes</strong>
    {plane.custom.map((b, i) => {
      function update(patch: Partial<C.CustomBiome>) {
        change({ custom: plane.custom.with(i, { ...b, ...patch }) });
      }
      return <details key={i}>
        <summary>{b.name}</summary>
        <label>Name{nameInput('Biome name', b.name, (name) => update({ name }))}</label>
        <label>Colour<input type="color" value={b.color} onChange={(e) => update({ color: e.target.value })} /></label>
        <label>Texture<select aria-label="Texture" value={b.texture} onChange={(e) => update({ texture: e.target.value as C.CustomBiome['texture'] })}>
          {C.textures.map((t) => <option key={t}>{t}</option>)}
        </select></label>
        <label>Density{numberInput('Density', b.density, 0, 5, (density) => update({ density }))}</label>
        {b.icons.map(([icon, weight], j) => <div key={j} className="row">
          <select aria-label={'Icon ' + (j + 1)} value={icon} onChange={(e) => update({ icons: b.icons.with(j, [e.target.value, weight]) })}>
            {C.sprites.map((s) => <option key={s}>{s}</option>)}
          </select>
          {numberInput('Weight ' + (j + 1), weight, Number.MIN_VALUE, 100, (n) => update({ icons: b.icons.with(j, [icon, n]) }))}
          <button aria-label={'Remove icon ' + (j + 1)} onClick={() => update({ icons: b.icons.filter((_, k) => k !== j) })}>×</button>
        </div>)}
        <button disabled={b.icons.length >= 8} onClick={() => update({ icons: [...b.icons, [C.sprites[0], 1]] })}>Add icon</button>
        <p>Applies to all land matching the selected limits. Later biomes take priority.</p>
        {([['temp', 'Temperature (°C)', -100, 100], ['rain', 'Rain (mm/yr)', 0, 20000], ['height', 'Height (m)', -11000, 9000]] as const)
          .map(([k, label, min, max]) => {
            const range = b[k];
            return <div key={k}>
              <label>{label}<input type="checkbox" checked={!!range} onChange={(e) => {
                const next = { ...b };
                if (e.target.checked) next[k] = [min, max];
                else delete next[k];
                change({ custom: plane.custom.with(i, next) });
              }} /></label>
              {range && <div className="row">
                Min {numberInput(label + ' minimum', range[0], min, range[1], (n) => update({ [k]: [n, range[1]] }))}
                Max {numberInput(label + ' maximum', range[1], range[0], max, (n) => update({ [k]: [range[0], n] }))}
              </div>}
            </div>;
          })}
        <label>Replaces
          <select multiple aria-label="Replaces" value={b.replaces?.map(String) ?? []}
            onChange={(e) => update({ replaces: Array.from(e.target.selectedOptions, (o) => +o.value) })}>
            {C.biomes.map((base, id) => <option key={id} value={id}>{plane.looks.find((l) => l.biome === id)?.name ?? base.name}</option>)}
          </select>
        </label>
        {/* Removing a custom biome shifts the ids of later custom biomes. */}
        <button onClick={() => change({ custom: plane.custom.filter((_, k) => k !== i) })}>Remove biome</button>
      </details>;
    })}
    <button disabled={plane.custom.length >= C.customLimit} onClick={() => change({ custom: [...plane.custom, {
      name: 'New biome', color: '#789951', texture: 'grass', density: 1, icons: [], height: [9000, 9000],
    }] })}>Add biome</button>
  </details>;
}
