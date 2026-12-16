import { useEffect, useState } from 'react';
import * as C from '@worldstack/core';
import type { TrashItem } from '@worldstack/storage';
import { Icon } from './icon.js';
import type { Context } from './workspace.js';

export function Settings({
  ctx,
  panel,
  setPanel,
  setPin,
  tabs,
}: {
  ctx: Context;
  panel: string;
  setPanel: (s: string) => void;
  setPin: (d?: C.WorldDate) => void;
  tabs: string[];
}) {
  const { world, run, visit, can } = ctx;
  const { index } = world;
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [type, setType] = useState(C.listTypes(index)[0]?.id ?? '');
  const [kind, setKind] = useState<C.FieldKind>('text');
  const t = C.getType(index, type);

  const cal = C.defaultCalendar(index);
  useEffect(() => {
    if (panel === 'Trash' && can()) run(async () => setTrash(await world.listTrash()));
  }, []);
  if (panel === 'Calendar')
    return (
      <>
        {cal && <DatePicker key={JSON.stringify(cal)} {...{ cal, ctx, setPin, setPanel }} />}
        {can() && (
          <>
            {cal && (
              <>
                <label>
                  Default calendar
                  <select
                    aria-label="Default calendar"
                    value={cal.id}
                    onChange={(e) => {
                      if (can()) C.setDefaultCalendar(index, e.target.value);
                    }}
                  >
                    {C.listCalendars(index).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <CalendarRules key={JSON.stringify(cal)} cal={cal} ctx={ctx} />
              </>
            )}
            <details open={!cal}>
              <summary>
                <Icon name="plus" /> Add calendar
              </summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  run(() => {
                    const template = C.CALENDAR_TEMPLATES[Number(data.get('template'))]!;
                    const c = C.addCalendar(index, {
                      ...template,
                      name: String(data.get('name')) || template.name,
                    });
                    C.setDefaultCalendar(index, c.id);
                  });
                }}
              >
                <select name="template" aria-label="Calendar template">
                  {C.CALENDAR_TEMPLATES.map((t, i) => (
                    <option key={i} value={i}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <input name="name" placeholder="Calendar name" />
                <button>Add calendar</button>
              </form>
            </details>
          </>
        )}
      </>
    );
  if (!can()) return null;
  if (panel === 'Trash')
    return (
      <>
        {trash.length
          ? trash.map((item) => (
              <p key={item.id}>
                {item.name}
                <button
                  onClick={() =>
                    run(async () => {
                      if (can()) {
                        await world.restoreEntity(item.id);
                        visit(item.id);
                        setPanel('');
                      }
                    })
                  }
                >
                  <Icon name="return" /> Restore
                </button>
              </p>
            ))
          : 'Trash is empty'}
      </>
    );
  if (panel !== 'Types') return null;
  const types = C.listTypes(index);
  const targets = types.some((t) => t.id === C.MAP_TYPE)
    ? types
    : [...types, { id: C.MAP_TYPE, name: 'Map' }];
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const name = String(new FormData(form).get('name'));
          run(() => {
            setType(C.addType(index, { name, icon: 'book', color: '#9a2f1f', fields: [] }).id);
            form.reset();
          });
        }}
      >
        <input name="name" placeholder="Type name" required />
        <button>
          <Icon name="plus" /> Add type
        </button>
      </form>
      {t && (
        <>
          <select aria-label="Edit type" value={type} onChange={(e) => setType(e.target.value)}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {C.DEFAULT_TEMPLATES.some(
            (template) => template.name === t.name && template.fields.some((f) => f.kind === 'link'),
          ) && (
            <button
              onClick={() => {
                if (
                  can() &&
                  confirm(
                    'Restore missing default fields and choices and apply default link restrictions? Existing values are kept.',
                  )
                )
                  run(() => C.applyDefaultFields(index, type));
              }}
            >
              Update {t.name} defaults
            </button>
          )}
          {t.fields
            .filter((f) => !f.gmOnly || can())
            .map((f) => (
              <div key={f.id}>
                <div className="row">
                  {f.gmOnly && <small>GM only</small>}<input
                    aria-label="Field label"
                    defaultValue={f.label}
                    onBlur={(e) => {
                      const name = e.target.value;
                      if (name !== f.label) run(() => C.renameField(index, type, f.id, name));
                    }}
                  />
                  <select
                    aria-label="Convert field"
                    value={f.kind}
                    onChange={(e) => {
                      const k = e.target.value as C.FieldKind;
                      if (!confirm('Convert this field across all entities?')) return;
                      run(async () => {
                        const { docs, failed } = await world.entityDocsOfType(type);
                        try {
                          const privateDocs = f.gmOnly ? await Promise.all(docs.map(d=>
                            world.named('entity/'+C.entityMeta(d).id+'/gm'))) : [];
                          if (failed.length || !can()) throw Error('Cannot convert every entity');
                          C.changeFieldKind(
                            index,
                            type,
                            f.id,
                            k,
                            k === 'select' ? { choices: ['Unknown'] } : {},
                            docs, privateDocs, ctx.view.index,
                          );
                        } finally {
                          for (const d of docs) {
                            const id = C.entityMeta(d).id;
                            if (!tabs.includes(id)) world.releaseEntity(id);
                          }
                        }
                      });
                    }}
                  >
                    {C.FIELD_KINDS.map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => {
                      if (confirm('Remove this field definition?'))
                        run(() => C.removeField(index, type, f.id));
                    }}
                  >
                    Remove
                  </button>
                </div>
                {f.kind === 'link' && (
                  <details className="link-types">
                    <summary>
                      Allowed types ·{' '}
                      {f.options.allowedTypes?.length
                        ? f.options.allowedTypes
                            .map((id) => targets.find((t) => t.id === id)?.name ?? 'Missing type')
                            .join(', ')
                        : 'Any'}
                    </summary>
                    <p>Leave all unchecked to allow any type.</p>
                    {targets.map(({ id, name }) => {
                      const allowed = f.options.allowedTypes ?? [];
                      return (
                        <label key={id}>
                          <input
                            type="checkbox"
                            aria-label={f.label + ' allows ' + name}
                            checked={allowed.includes(id)}
                            onChange={(e) => {
                              const allowedTypes = e.target.checked
                                ? [...allowed, id]
                                : allowed.filter((x) => x !== id);
                              run(() => {
                                if (can())
                                  C.setFieldOptions(index, type, f.id, { ...f.options, allowedTypes });
                              });
                            }}
                          />
                          {name}
                        </label>
                      );
                    })}
                  </details>
                )}
                {f.kind === 'select' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const choice = String(new FormData(form).get('choice')).trim();
                      run(() => {
                        if (!can()) throw Error('Editing permission lost');
                        C.setFieldOptions(index, type, f.id, {
                          ...f.options,
                          choices: [...(f.options.choices ?? []), choice],
                        });
                        form.reset();
                      });
                    }}
                  >
                    <input name="choice" required placeholder={`New ${f.label} choice`} />
                    <button>Add choice</button>
                  </form>
                )}
              </div>
            ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const data = new FormData(form);
              run(() => {
                C.addField(index, type, {
                  label: String(data.get('label')), gmOnly:data.has('gmOnly'),
                  kind,
                  options:
                    kind === 'select'
                      ? {
                          choices: String(data.get('choices'))
                            .split(',')
                            .map((s) => s.trim()),
                        }
                      : kind === 'link' || kind === 'image'
                        ? { many: data.has('many') }
                        : {},
                });
                form.reset();
                setKind('text');
              });
            }}
          >
            <input name="label" placeholder="Field name" required /><label><input type="checkbox" name="gmOnly" /> GM only</label>
            <select
              aria-label="Field kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as C.FieldKind)}
            >
              {C.FIELD_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            {kind === 'select' && <input name="choices" required placeholder="Comma-separated choices" />}
            {(kind === 'link' || kind === 'image') && (
              <label>
                <input name="many" type="checkbox" />
                {kind === 'image' ? 'Multiple images' : 'Multiple targets'}
              </label>
            )}
            <button>
              <Icon name="plus" /> Add field
            </button>
          </form>
        </>
      )}
    </>
  );
}

function DatePicker({
  cal,
  ctx,
  setPin,
  setPanel,
}: {
  cal: C.CalendarDef;
  ctx: Context;
  setPin: (d?: C.WorldDate) => void;
  setPanel: (s: string) => void;
}) {
  const { world, now, can, run } = ctx;
  const [text, setText] = useState(now ? C.formatDate(cal, now) : '');
  const campaign = C.campaignDate(world.index);
  let date: C.WorldDate | undefined;
  try {
    date = C.parseDate(cal, text, now);
  } catch {
    /* Partial dates are normal while typing. */
  }
  function apply(shared: boolean) {
    run(() => {
      if (!date) throw Error('Enter a valid calendar date');
      if (shared) {
        if (!can()) return;
        C.setCampaignDate(world.index, date);
        setPin();
      } else setPin(date);
      setPanel('');
    });
  }
  return (
    <form
      className="date-picker"
      onSubmit={(e) => {
        e.preventDefault();
        apply(false);
      }}
    >
      <small>Campaign · {campaign ? C.formatDate(cal, campaign) : 'No date set'}</small>
      <label>
        Year or date
        <input
          name="date"
          placeholder="Year or date"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <output>
        {date
          ? [C.weekday(cal, date.day), C.formatDate(cal, date)].filter(Boolean).join(' · ')
          : 'Enter a year, date or relative date like tomorrow.'}
      </output>
      <div className="row">
        <button disabled={!date}>
          <Icon name="calendar" /> View date
        </button>
        {can() && (
          <button className="primary" type="button" disabled={!date} onClick={() => apply(true)}>
            <Icon name="save" /> Set Campaign Date
          </button>
        )}
      </div>
    </form>
  );
}

function CalendarRules({ cal, ctx }: { cal: C.CalendarDef; ctx: Context }) {
  const [draft, set] = useState(cal);
  const [json, advanced] = useState<string>();
  const [week, setWeek] = useState(cal.weekdays.join(', '));
  const { segments } = draft;
  function change(i: number, patch: Partial<C.Segment>) {
    set({ ...draft, segments: segments.map((s, j) => (i === j ? { ...s, ...patch } : s)) });
  }
  const definition = {
    ...draft,
    weekdays:
      week === draft.weekdays.join(', ') ? draft.weekdays : week ? week.split(',').map((d) => d.trim()) : [],
  };
  const day = ctx.now ?? { day: 0, precision: 'day' as const, circa: false };
  let preview: string;
  try {
    const c = C.validateCalendar(json === undefined ? definition : { ...JSON.parse(json), id: cal.id });
    preview = [
      C.weekday(c, day.day),
      C.formatDate(c, day),
      c.segments.length ? C.yearLength(c, C.toParts(c, day.day).year) + ' days this year' : '',
    ]
      .filter(Boolean)
      .join(' · ');
  } catch (e) {
    preview = String(e);
  }
  return (
    <details className="calendar-rules">
      <summary>
        <Icon name="edit" /> Edit calendar rules
      </summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const section = e.currentTarget.closest('details')!;
          ctx.run(() => {
            if (!ctx.can()) return;
            C.updateCalendar(
              ctx.world.index,
              json === undefined ? definition : { ...JSON.parse(json), id: cal.id },
            );
            section.open = false;
          });
        }}
      >
        {json === undefined ? (
          <>
            <label>
              Name
              <input required value={draft.name} onChange={(e) => set({ ...draft, name: e.target.value })} />
            </label>
            <label>
              Weekdays, separated by commas
              <input value={week} onChange={(e) => setWeek(e.target.value)} />
            </label>
            {!segments.length && (
              <label>
                Day label
                <input
                  required
                  value={draft.dayLabel ?? 'Day'}
                  onChange={(e) => set({ ...draft, dayLabel: e.target.value })}
                />
              </label>
            )}
            <div className="row">
              <small>Year order</small>
              <button
                type="button"
                onClick={(e) => {
                  const form = e.currentTarget.form;
                  set({ ...draft, segments: [...segments, { name: '', days: 30 }] });
                  requestAnimationFrame(() =>
                    form?.querySelector<HTMLInputElement>('.months > div:last-child input')?.focus(),
                  );
                }}
              >
                <Icon name="plus" /> Add month
              </button>
            </div>
            {segments.length > 0 && (
              <div className="months">
                <div>
                  <span>Name</span>
                  <span>Days</span>
                  <span>Festival</span>
                </div>
                {segments.map((s, i) => (
                  <div key={i}>
                    <input
                      aria-label={'Month ' + (i + 1)}
                      required
                      value={s.name}
                      onChange={(e) => change(i, { name: e.target.value })}
                    />
                    <input
                      aria-label={'Days in month ' + (i + 1)}
                      required
                      type="number"
                      min="1"
                      value={s.days || ''}
                      onChange={(e) => change(i, { days: Number(e.target.value) })}
                    />
                    <input
                      aria-label={'Intercalary ' + (i + 1)}
                      title="Between months"
                      type="checkbox"
                      checked={!!s.intercalary}
                      onChange={(e) => change(i, { intercalary: e.target.checked })}
                    />
                    <button
                      type="button"
                      aria-label={'Remove month ' + (i + 1)}
                      onClick={() => set({ ...draft, segments: segments.filter((_, j) => i !== j) })}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={() => advanced(JSON.stringify(definition, null, 2))}>
              Advanced rules · JSON
            </button>
          </>
        ) : (
          <>
            <textarea
              name="rules"
              aria-label="Calendar JSON"
              rows={12}
              value={json}
              onChange={(e) => advanced(e.target.value)}
            />
            <button
              type="button"
              onClick={() =>
                ctx.run(() => {
                  const c = C.validateCalendar({ ...JSON.parse(json), id: cal.id });
                  set(c);
                  setWeek(c.weekdays.join(', '));
                  advanced(undefined);
                })
              }
            >
              Back to fields
            </button>
          </>
        )}
        <output>{preview}</output>
        <button className="primary">
          <Icon name="save" /> Save calendar
        </button>
      </form>
    </details>
  );
}
