import { useEffect, useReducer, useState } from 'react';
import * as C from '@worldstack/core';
import { XmlElement, type Doc } from 'yjs';
import type { Context } from './workspace.js';
import { Atlas } from './atlas.js';
import { Icon } from './icon.js';
import { Body } from './body.js';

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
  const { index } = world;
  const { id, name, typeId } = entry;
  const [doc, load] = useState<Doc>();
  const [caused, setCaused] = useState<string[]>([]);
  const [back, setBack] = useState<string[]>([]);
  const [failed, fail] = useState(false);
  const [, update] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    let live = true;
    run(async () => {
      try {
        const d = await world.entity(id);
        if (live) load(d);
      } catch (e) {
        if (live) fail(true);
        throw e;
      }
    });
    return () => {
      live = false;
    };
  }, [id]);
  useEffect(() => {
    if (!doc) return;
    doc.on('update', update);
    return () => doc.off('update', update);
  }, [doc]);
  useEffect(() => {
    let live = true;
    if (links && can())
      run(async () => {
        const ids = await world.backlinks(id);
        const changes = await world.causedBy(id);
        if (live) {
          setBack(ids);
          setCaused(changes.map((c) => c.id));
        }
      });
    return () => {
      live = false;
    };
  }, [links, revision, can()]);
  const visible = entries.some((e) => e.id === id);
  if (!doc || (!can() && !visible))
    return <p>{failed ? 'Unable to load entity' : !visible ? 'Outside the viewing date' : 'Opening…'}</p>;
  const type = C.getType(index, typeId);
  const fields = type?.fields.filter((f) => !f.gmOnly) ?? [];
  const data = { entry, ctx, doc };
  const cal = C.defaultCalendar(index);
  const bound = (b?: C.Bound) => (b ? describe(ctx, b) : '…');
  const values = C.getFieldValues(doc);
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
  const pins = C.mapPins(doc);
  if (canvas) return <Atlas {...data} pins={pins} />;
  for (const [, pin] of pins) outgoing.push(pin.entityId);
  function mentions(node: unknown) {
    if (!(node instanceof XmlElement)) return;
    const target = node.getAttribute('entityId');
    if (node.nodeName === 'mention' && typeof target === 'string') outgoing.push(target);
    node.toArray().forEach(mentions);
  }
  if (now) C.visibleBlocks(doc, now.day, C.resolver(index)).forEach(mentions);
  else
    C.entityBody(doc)
      .toArray()
      .filter((b) => can() || !(b instanceof XmlElement && C.blockRange(b)))
      .forEach(mentions);
  function targets(ids: string[]) {
    return entries
      .filter((e) => ids.includes(e.id))
      .map((e) => (
        <button key={e.id} data-entity={e.id} onClick={(ev) => visit(e.id, ev.shiftKey)}>
          {e.name}
        </button>
      ));
  }
  return (
    <div className="reading">
      <article className={visible ? '' : 'past'}>
        <div className="row">
          <small>{type?.name}</small>
          {can() && (
            <button
              onClick={() =>
                run(async () => {
                  if (can()) {
                    await world.trashEntity(id);
                    dismiss(id);
                  }
                })
              }
            >
              <Icon name="trash" /> Move to trash
            </button>
          )}
        </div>
        <input
          key={name}
          className="title"
          aria-label="Entity title"
          readOnly={!can()}
          defaultValue={name}
          onBlur={(e) => {
            const n = e.target.value;
            if (n !== name && can()) run(() => C.renameEntity(index, doc, n));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <div className="ornament">✦</div>
        {!visible && <p>Outside the viewing date</p>}
        {entry.exists && can() && (
          <p>
            {bound(entry.exists.from)} – {bound(entry.exists.to)} {C.existenceIssues(index, doc).join(', ')}
          </p>
        )}
        {can() && cal && now && (
          <details>
            <summary>Existence</summary>
            <button onClick={() => run(() => C.setExistence(index, doc, { ...entry.exists, from: now }))}>
              Start here
            </button>
            <button onClick={() => run(() => C.endExistence(index, doc, now))}>End here</button>
            <button onClick={() => run(() => C.setExistence(index, doc, null))}>Timeless</button>
          </details>
        )}
        <div className="columns">
          {fields.length > 0 && (
            <aside>
              {typeof hash === 'string' && <Picture key={hash} ctx={ctx} hash={hash} />}
              <h3>{name}</h3>
              {fields.map((f) => (
                <Field
                  key={f.id}
                  {...data}
                  f={f}
                  raw={values[f.id]}
                  value={visibleValue(f)}
                  portrait={f === portrait}
                />
              ))}
            </aside>
          )}
          <Body {...data} />
        </div>
      </article>
      {links && (
        <section className="links">
          <small>Links to</small>
          {targets(outgoing)}
          {can() && (
            <>
              <small>Mentioned in · all time</small>
              {targets(back)}
              {caused.length > 0 && (
                <>
                  <small>Changes caused</small>
                  {targets(caused)}
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function describe(ctx: Context, v: unknown): string {
  const index = ctx.world.index;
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
      const bytes = await ctx.world.readAsset(hash);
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
  return url ? <img src={url} alt="Entity image" /> : null;
}
function Field({
  ctx,
  doc,
  entry,
  f,
  raw,
  value,
  portrait,
}: Data & { f: C.FieldDef; raw: unknown; value: unknown; portrait: boolean }) {
  const { can, now, run, world, entries, visit } = ctx;
  const { index } = world;
  const timeline = C.isTimeline(raw) ? raw : undefined;
  const writable = can(entry.id);
  const [uploading, setUploading] = useState(false);
  const [record, setRecord] = useState(false);
  const [event, anchor] = useState('');
  const at = event ? { event, edge: 'start' as const } : now;
  function commit(v: unknown) {
    run(() => {
      if (!can(entry.id)) throw Error('Editing permission lost');
      if (record && at) C.recordChange(index, doc, f.id, v, at);
      else C.correctAt(index, doc, f.id, v, now?.day ?? 0);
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
  const warning = can() ? C.attentionFields(index, doc)[f.id] : undefined;
  return (
    <section className={'field' + (record ? ' recording' : '')}>
      <div className="row field-head">
        <span>{label}</span>
        <span className="field-actions">
          {writable && at && value != null && (
            <button
              className="icon-button"
              title={'End value' + (record ? ' at change date' : ' here')}
              aria-label={'End value for ' + label}
              onClick={() =>
                run(() => {
                  if (can(entry.id)) C.endValueAt(index, doc, f.id, at);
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
                data-entity={e.id}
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
                    <button data-entity={e.id} onClick={(ev) => visit(e.id, ev.shiftKey)}>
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
