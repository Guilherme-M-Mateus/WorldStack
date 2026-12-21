import { CreateCityButton } from './city.js';
import {KnownBox,Reveals} from './secrets.js';
import {PlayedBy} from './notes.js';
import {tableView} from '@worldstack/storage';
import { useEffect, useReducer, useState } from 'react';
import * as C from '@worldstack/core';
import { XmlElement, Doc } from 'yjs';
import type { Context } from './workspace.js';
import { Atlas } from './atlas.js';
import { Icon } from './icon.js';
import { Body } from './body.js';
import { editable, openMenu } from './menu.js';
import { dropTarget } from './drag.js';

type Data = { ctx: Context; doc: Doc; entry: C.IndexEntry };
export function Page({
  entry,
  ctx,
  dismiss,
  links,
  canvas = false,
}: {
  entry: C.IndexEntry;
  ctx: Context;
  dismiss: (id: string) => void;
  links: boolean;
  canvas?: boolean;
}) {
  const { world, can, run, now, entries, visit, revision } = ctx;
  const { index } = ctx.view;
  const { id, name, typeId } = entry;
  const published = !!C.getEntry(world.index, id);
  const owner = published ? world.index : ctx.view.gm;
  const [gm, setGm] = useState<Doc>();
  const [doc, load] = useState<Doc>();
  const [caused, setCaused] = useState<string[]>([]);
  const [back, setBack] = useState<string[]>([]);
  const [failed, fail] = useState(false);
  const [, update] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    let live = true;
    run(async () => {
      try {
        const d = await ctx.view.doc(id);
        const g = ctx.view.gm ? await world.named('entity/' + id + '/gm') : undefined;
        ctx.track(d);
        if (g) ctx.track(g);
        if (live) setGm(g);
        if (live) load(d);
      } catch (e) {
        if (live) fail(true);
        throw e;
      }
    });
    return () => {
      live = false;
    };
  }, [id, published, !owner && revision]);
  useEffect(() => {
    if (!doc) return;
    doc.on('update', update);
    gm?.on('update', update);
    return () => {
      doc.off('update', update);
      gm?.off('update', update);
    };
  }, [doc, gm]);
  useEffect(() => {
    let live = true;
    if (links)
      run(async () => {
        const ids = await (await tableView(world, ctx.audience, now?.day)).backlinks(id);
        const changes = can() ? await world.causedBy(id) : [];
        if (live) {
          setBack(ids);
          setCaused(changes.map((c) => c.id));
        }
      });
    return () => {
      live = false;
    };
  }, [links, revision, can(), now?.day]);
  const visible = entries.some((e) => e.id === id);
  if (!doc || (!can() && !visible))
    return <p>{failed ? 'Unable to load entity' : !visible ? 'Outside the viewing date' : 'Opening…'}</p>;
  const type = C.getType(index, typeId);
  const pub = C.getFieldValues(doc);
  const page = C.visiblePage(ctx.audience, id, pub, gm ? C.getFieldValues(gm) : {}, ctx.view.k);
  const fields = type?.fields.filter((f) => !f.gmOnly || page.gm || Object.hasOwn(page.fields, f.id)) ?? [];
  const data = { entry, ctx, doc };
  const cal = C.defaultCalendar(index);
  const bound = (b?: C.Bound) => (b ? describe(ctx, b) : '…');
  const values = page.fields;
  const resolve = C.resolver(index);
  function visibleValue(f: C.FieldDef) {
    const raw = values[f.id];
    return now ? C.valueAt(raw, now.day, resolve) : C.isTimeline(raw) ? undefined : raw;
  }
  const portrait = fields.find((f) => f.kind === 'image' && !f.options.many);
  const hash = portrait && visibleValue(portrait);
  const outgoing = fields
    .filter((f) => f.kind === 'link')
    .flatMap((f) => {
      const value = visibleValue(f);
      return Array.isArray(value) ? value : [];
    });
  if (canvas) return <Atlas {...data} gm={gm} />;
  if (typeId === C.MAP_TYPE) for (const feature of C.mapFeatures(doc, gm, ctx.view.known).values())
    if ('entityId' in feature) outgoing.push(feature.entityId);
  function mentions(node: unknown) {
    if (!(node instanceof XmlElement)) return;
    const target = node.getAttribute('entityId');
    if (node.nodeName === 'mention' && typeof target === 'string') outgoing.push(target);
    node.toArray().forEach(mentions);
  }
  const bodies = [
    C.entityBody(doc),
    ...(gm ? [C.entityBody(gm)] : []),
    ...page.snippets.flatMap((s) => (s.kind === 'text' && s.body ? [s.body] : [])),
  ];
  for (const body of bodies)
    for (const block of body.toArray()) {
      const when = block instanceof XmlElement && C.blockRange(block);
      if (!when || (now ? C.inRange(when, now.day, resolve) : page.gm)) mentions(block);
    }
  const isSession = (b: string) => entries.find((e) => e.id === b)?.typeId === C.SESSION_TYPE;
  function targets(ids: string[]) {
    return entries
      .filter((e) => ids.includes(e.id))
      .map((e) => (
        <button key={e.id} data-entity={e.id} draggable onClick={(ev) => visit(e.id, ev.shiftKey)}>
          {e.name}
        </button>
      ));
  }
  const trash = () =>
    run(async () => {
      if (can()) {
        await world.trashEntity(id);
        dismiss(id);
      }
    });
  const kicker = (
    <div className="kicker">
      <small>{type?.name}</small>
      {!published && <strong className="badge">{gm ? '🔒 Secret' : 'Known to you'}</strong>}
      <span className="space" />
      {can() && type?.name === 'Location' && <CreateCityButton ctx={ctx} entry={entry} />}
      {gm && can() && published && typeId === C.SESSION_TYPE && <button onClick={() => visit('run:' + id)}>Run</button>}
      {gm && can() && <Visibility ctx={ctx} id={id} published={published} />}
      {can() && (
        <button className="icon-button" title="Move to trash" aria-label="Move to trash" onClick={trash}>
          <Icon name="trash" />
        </button>
      )}
    </div>
  );
  return (
    <div className="reading">
      <article
        className={visible ? '' : 'past'}
        onContextMenu={(e) => {
          const t = e.target as Element;
          if (editable(t) || t.closest('[data-entity], .field')) return;
          openMenu(e, [
            can() && { label: 'Rename', icon: 'edit', onSelect: () => e.currentTarget.querySelector<HTMLTextAreaElement>('.title')?.focus() },
            { label: 'Copy name', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(name) },
            gm && can() && published && typeId === C.SESSION_TYPE && { label: 'Run session', icon: 'book-open', onSelect: () => visit('run:' + id) },
            can() && cal && now && 'separator',
            can() && cal && now && { label: 'Starts at viewing date', icon: 'timeline', onSelect: () => run(() => C.setExistence(owner!, doc, { ...entry.exists, from: now })) },
            can() && cal && now && { label: 'Ends at viewing date', icon: 'end', onSelect: () => run(() => C.endExistence(owner!, doc, now)) },
            can() && cal && entry.exists && { label: 'Make timeless', icon: 'return', onSelect: () => run(() => C.setExistence(owner!, doc, null)) },
            'separator',
            can() && { label: 'Move to trash', icon: 'trash', danger: true, onSelect: trash },
          ], name);
        }}
      >
        <div className={'columns' + (fields.length ? '' : ' single')}>
          <header className="page-head">
            {kicker}
            <textarea
              key={name}
              className="title"
              rows={1}
              aria-label="Entity title"
              readOnly={!can()}
              defaultValue={name}
              spellCheck={false}
              ref={(el) => {
                if (el) fit(el);
              }}
              onInput={(e) => fit(e.currentTarget)}
              onBlur={(e) => {
                const n = e.target.value.replace(/\s*\n\s*/g, ' ').trim();
                if (n && n !== name && can()) run(() => C.renameEntity(owner!, doc, n));
                else e.target.value = name;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
                if (e.key === 'Escape') {
                  e.currentTarget.value = name;
                  e.currentTarget.blur();
                }
              }}
            />
            <div className="ornament">✦</div>
            {!visible && <p>Outside the viewing date</p>}
            {entry.exists && can() && (
              <p className="existence">
                <Icon name="timeline" /> {bound(entry.exists.from)} – {bound(entry.exists.to)} {C.existenceIssues(index, doc).join(', ')}
              </p>
            )}
            {can() && cal && now && (
              <details>
                <summary>Existence</summary>
                <button onClick={() => run(() => C.setExistence(owner!, doc, { ...entry.exists, from: now }))}>
                  Start here
                </button>
                <button onClick={() => run(() => C.endExistence(owner!, doc, now))}>End here</button>
                <button onClick={() => run(() => C.setExistence(owner!, doc, null))}>Timeless</button>
              </details>
            )}
            <PlayedBy ctx={ctx} id={id} />
          </header>
          {fields.length > 0 && (
            <aside className="infobox">
              {typeof hash === 'string' ? (
                <Picture key={hash} ctx={ctx} hash={hash} />
              ) : (
                portrait && <div className="portrait-placeholder" aria-hidden="true">{initials(name)}</div>
              )}
              <h3>{name}</h3>
              {fields.map((f) => (
                <Field
                  key={f.id}
                  {...data}
                  gm={f.gmOnly && !Object.hasOwn(pub, f.id) ? gm : undefined}
                  known={!owner || (!gm && !Object.hasOwn(pub, f.id) && Object.hasOwn(values, f.id))}
                  f={f}
                  raw={values[f.id]}
                  value={visibleValue(f)}
                  portrait={f === portrait}
                />
              ))}
            </aside>
          )}
          <div className="page-bodies">
            <Body {...data} />
            {gm && <Reveals {...data} gm={gm} />}
            <KnownBox ctx={ctx} snippets={page.snippets} />
          </div>
        </div>
      </article>
      {links && (
        <section className="links">
          <small>Links to</small>
          {targets(outgoing)}
          <small>Mentioned in</small>
          {targets(back.filter((b) => !isSession(b)))}
          {back.some(isSession) && (
            <>
              <small>Sessions</small>
              {targets(back.filter(isSession))}
            </>
          )}
          {caused.length > 0 && (
            <>
              <small>Changes caused</small>
              {targets(caused)}
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** Grows the title box to fit long names instead of cutting them off. */
function fit(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}
const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('');
function describe(ctx: Context, v: unknown): string {
  const index = ctx.view.index;
  const cal = C.defaultCalendar(index);
  if (C.isWorldDate(v)) return cal ? C.formatDate(cal, v) : 'Day ' + v.day;
  if (C.isBound(v) && 'event' in v)
    return (C.getEntry(index, v.event)?.name ?? 'Missing event') + ' · ' + v.edge;
  if (Array.isArray(v))
    return v.map((x) => (typeof x === 'string' ? (C.getEntry(index, x)?.name ?? x) : String(x))).join(', ');
  return String(v ?? '');
}
function Picture({ ctx, hash }: { ctx: Context; hash: string }) {
  const [url, set] = useState('');
  useEffect(() => {
    let live = true,
      url = '';
    ctx.run(async () => {
      const bytes = await ctx.world.readAsset(hash).catch(()=>undefined);
      if (!bytes) return;
      if (live) {
        url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
        set(url);
      }
    });
    return () => {
      live = false;
      URL.revokeObjectURL(url);
    };
  }, [hash]);
  return url ? <img src={url} alt="Entity image" /> : <small>Image unavailable</small>;
}
function Field({
  ctx,
  doc,
  entry,
  f,
  raw,
  value,
  portrait,gm,known,
}: Data & { gm:Doc|undefined;known:boolean; f: C.FieldDef; raw: unknown; value: unknown; portrait: boolean }) {
  const { can, now, run, world, entries, visit } = ctx;
  const {index} = ctx.view;
  const timeline = C.isTimeline(raw) ? raw : undefined;
  const writable = !known && can(entry.id);
  function edit(change:(d:Doc)=>void) {
    if (!writable || !can(entry.id)) throw Error('Editing permission lost');
    if (!gm) return change(doc);
    if (!can() || doc.getMap('fields').has(f.id)) throw Error('Check field visibility');
    const copy = new Doc();
    for (const [k,v] of doc.getMap('meta')) copy.getMap('meta').set(k,v);
    for (const [k,v] of gm.getMap('fields')) copy.getMap('fields').set(k,v);
    change(copy);
    C.setField(index,doc,f.id,C.getFieldValues(copy)[f.id] ?? null,gm);
  }
  const [uploading, setUploading] = useState(false);
  const [record, setRecord] = useState(false);
  const [event, anchor] = useState('');
  const at = event ? { event, edge: 'start' as const } : now;
  function commit(v: unknown) {
    run(() => {
      if (!can(entry.id)) throw Error('Editing permission lost');
      edit(d=>record && at ? C.recordChange(index,d,f.id,v,at) : C.correctAt(index,d,f.id,v,now?.day ?? 0));
      setRecord(false);
      anchor('');
    });
  }
  const choices = f.options.choices ?? [];
  const label = f.label;
  const current = f.kind === 'list' && Array.isArray(value) ? value.join(', ') : describe(ctx, value);
  const selected = Array.isArray(value) ? value : [];
  const linked = entries.filter((e) => selected.includes(e.id));
  const linkable = entries.filter(
    (e) => !f.options.allowedTypes?.length || f.options.allowedTypes.includes(e.typeId),
  );
  const droppable = f.kind === 'link' && writable;
  const warning = gm && raw !== undefined ? C.validateFieldValue(f,raw)
    : can() ? C.attentionFields(index, doc)[f.id] : undefined;
  return (
    <section
      className={'field' + (record ? ' recording' : '') + (droppable ? ' link-drop' : '')}
      {...(droppable && dropTarget((id) => {
        if (!linkable.some((e) => e.id === id) || selected.includes(id)) return;
        commit(f.options.many ? [...selected, id] : [id]);
      }))}
      data-drop={droppable ? (f.options.many ? 'Add to ' : 'Set ') + label : undefined}
      onContextMenu={(e) => {
        if (editable(e.target) || (e.target as Element).closest('[data-entity]')) return;
        const reveal = gm && can() && raw !== undefined && C.getEntry(world.index, entry.id);
        openMenu(e, [
          current && { label: 'Copy value', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(current) },
          writable && now && { label: record ? 'Cancel change' : 'Mark change on timeline', icon: 'timeline', onSelect: () => setRecord(!record) },
          writable && at && value != null && { label: 'End value here', icon: 'end', onSelect: () => run(() => edit((d) => C.endValueAt(index, d, f.id, at))) },
          reveal && { label: 'Reveal field to everyone', icon: 'eye', onSelect: () => run(() => { if (can() && C.getEntry(world.index, entry.id)) C.publishField(index, doc, gm, f.id); }) },
          writable && value != null && 'separator',
          writable && value != null && { label: 'Clear value', icon: 'close', danger: true, onSelect: () => commit(f.options.many || f.kind === 'link' ? [] : null) },
        ], label);
      }}
    >
      <div className="row field-head">
        <span>{label}</span>
        {known && <small>Known to you</small>}
        {gm && <small>GM only</small>}
        {gm && can() && raw!==undefined && C.getEntry(world.index,entry.id) &&
          <button className="icon-button" title="Reveal field to everyone" aria-label="Reveal field to everyone" onClick={()=>run(()=>{if(can() && C.getEntry(world.index,entry.id)) C.publishField(index,doc,gm,f.id);})}><Icon name="eye" /></button>}
        <span className="field-actions">
          {writable && at && value != null && (
            <button
              className="icon-button"
              title={'End value' + (record ? ' at change date' : ' here')}
              aria-label={'End value for ' + label}
              onClick={() =>
                run(() => {
                  edit(d=>C.endValueAt(index,d,f.id,at));
                })
              }
            >
              <Icon name="end" />
            </button>
          )}
          {writable && now && (
            <button
              className="icon-button"
              title={record ? 'Cancel change' : 'Mark change on timeline'}
              aria-label={(record ? 'Cancel change for ' : 'Mark Change on Timeline for ') + label}
              aria-pressed={record}
              onClick={() => setRecord(!record)}
            >
              <Icon name={record ? 'close' : 'timeline'} />
            </button>
          )}
        </span>
      </div>
      {record && (
        <label className="change-at">
          <Icon name="timeline" /> Changes from
          <select aria-label="Change date" value={event} onChange={(e) => anchor(e.target.value)}>
            <option value="">Viewing date</option>
            {entries
              .filter((e) => e.exists?.from && C.getType(index, e.typeId)?.name === 'Event')
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} start
                </option>
              ))}
          </select>
        </label>
      )}
      {f.kind === 'link' ? (
        writable && !f.options.many ? (
          <div className="link-pick">
            <select
              aria-label={label}
              value={selected[0] ?? ''}
              onChange={(e) => commit(e.target.value ? [e.target.value] : [])}
            >
              <option value="">No link</option>
              {linkable.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
            {linked.map((e) => (
              <button
                key={e.id}
                className="icon-button"
                title={'Open ' + e.name}
                aria-label={'Open ' + e.name}
                data-entity={e.id} draggable
                onClick={(ev) => visit(e.id, ev.shiftKey)}
              >
                <Icon name="next" />
              </button>
            ))}
          </div>
        ) : (
          <>
            {linked.length > 0 && (
              <div className="chips">
                {linked.map((e) => (
                  <span key={e.id} className="chip">
                    <button data-entity={e.id} draggable onClick={(ev) => visit(e.id, ev.shiftKey)}>
                      {e.name}
                    </button>
                    {writable && (
                      <button
                        aria-label={`Remove ${e.name} from ${label}`}
                        title="Remove link"
                        onClick={() => commit(selected.filter((x) => x !== e.id))}
                      >
                        <Icon name="close" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
            {!writable && !linked.length && <p className="empty-value">—</p>}
            {writable && (
              <select
                aria-label={label}
                value=""
                onChange={(e) => e.target.value && commit([...selected, e.target.value])}
              >
                <option value="">Add {label.toLowerCase()}…</option>
                {linkable
                  .filter((e) => !selected.includes(e.id))
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
              </select>
            )}
          </>
        )
      ) : f.kind === 'image' ? (
        <>
          {!portrait && typeof value === 'string' && <Picture key={value} ctx={ctx} hash={value} />}
          {f.options.many &&
            selected.map((hash, i) => (
              <div key={hash} className="gallery-item">
                <Picture ctx={ctx} hash={hash} />
                {writable && (
                  <button
                    className="icon-button"
                    disabled={uploading}
                    title="Remove image"
                    aria-label={`Remove ${label} image ${i + 1}`}
                    onClick={() => commit(selected.filter((h) => h !== hash))}
                  >
                    <Icon name="close" />
                  </button>
                )}
              </div>
            ))}
          {writable && (
            <label className={'upload-button' + (uploading ? ' busy' : '')}>
              <Icon name="upload" />
              {uploading
                ? 'Uploading…'
                : f.options.many
                  ? 'Add images'
                  : typeof value === 'string'
                    ? 'Replace image'
                    : 'Upload image'}
              <input
                className="visually-hidden"
                aria-label={label}
                type="file"
                multiple={!!f.options.many}
                disabled={uploading}
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  if (!files.length) return;
                  run(async () => {
                    if (
                      files.some(
                        (file) =>
                          file.size > 16 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type),
                      )
                    )
                      throw Error('Choose supported images up to 16 MiB each');
                    setUploading(true);
                    try {
                      const hashes = new Set(selected);
                      for (const file of files) {
                        if (!can(entry.id)) throw Error('Editing permission lost');
                        hashes.add(
                          await world.putAsset(new Uint8Array(await file.arrayBuffer()), file.type.slice(6)),
                        );
                      }
                      if (JSON.stringify(doc.getMap('fields').get(f.id)) !== JSON.stringify(raw))
                        throw Error('Images changed during upload. Select the files again.');
                      commit(f.options.many ? [...hashes] : [...hashes][0]);
                    } finally {
                      setUploading(false);
                    }
                  });
                }}
              />
            </label>
          )}
        </>
      ) : !writable ? (
        <p className={current ? '' : 'empty-value'}>{current || '—'}</p>
      ) : f.kind === 'select' && f.options.many ? (
        <details className="choice-picker">
          <summary>{selected.join(', ') || 'Choose ' + label}</summary>
          {choices.map((choice) => (
            <label key={choice}>
              <input
                type="checkbox"
                checked={selected.includes(choice)}
                onChange={(e) =>
                  commit(e.target.checked ? [...selected, choice] : selected.filter((v) => v !== choice))
                }
              />{' '}
              {choice}
            </label>
          ))}
        </details>
      ) : f.kind === 'select' || f.kind === 'boolean' ? (
        <select
          aria-label={label}
          value={current}
          onChange={(e) =>
            commit(!e.target.value ? null : f.kind === 'boolean' ? e.target.value === 'true' : e.target.value)
          }
        >
          <option value="">—</option>
          {(f.kind === 'boolean' ? ['true', 'false'] : choices).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      ) : (
        <input
          key={current + String(record) + now?.day}
          aria-label={label}
          type={f.kind === 'number' ? 'number' : 'text'}
          placeholder={f.kind === 'list' ? 'Comma-separated' : f.kind === 'date' ? 'Year or date' : '—'}
          defaultValue={current}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const v = e.target.value;
            if (v === current && !record) return;
            const cal = C.defaultCalendar(index);
            commit(
              !v
                ? null
                : f.kind === 'number'
                  ? Number(v)
                  : f.kind === 'list'
                    ? v.split(',').map((s) => s.trim())
                    : f.kind === 'date'
                      ? cal && C.parseDate(cal, v, now)
                      : v,
            );
          }}
        />
      )}
      {warning && <p>{warning}</p>}
      {can() && timeline && (
        <details>
          <summary>History</summary>
          {timeline.timeline.map((r, i) => (
            <p key={i}>
              {describe(ctx, r.from) || '…'} – {describe(ctx, r.to) || '…'} · {describe(ctx, r.value)}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

function Visibility({ ctx, id, published }: { ctx: Context; id: string; published: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onClick={() =>
        ctx.run(async () => {
          if (
            !ctx.can() ||
            busy ||
            (published && !confirm('Players may keep copies already delivered. Make secret again?'))
          )
            return;
          setBusy(true);
          try {
            await ctx.world.setPublic(id, !published);
          } finally {
            setBusy(false);
          }
        })
      }
    >
      {published ? 'Make secret again' : 'Reveal to everyone'}
    </button>
  );
}
