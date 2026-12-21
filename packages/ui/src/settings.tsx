import { useEffect, useState, type ReactNode } from 'react';
import * as C from '@worldstack/core';
import type { TrashItem } from '@worldstack/storage';
import { AssistantSettings } from './assistant.js';
import { Icon } from './icon.js';
import { SHORTCUTS } from './keys.js';
import type { Context } from './workspace.js';

export const SECTIONS = ['General', 'Calendar', 'Types', 'Assistant', 'Data', 'Shortcuts', 'Account'] as const;

const META: Record<string, { icon: string; about: string }> = {
  General: { icon: 'palette', about: 'How WorldStack looks and how much fits on screen.' },
  Calendar: { icon: 'calendar', about: 'The date your world is in, and the calendars it uses.' },
  Types: { icon: 'types', about: 'Define what kinds of entities exist and the fields they carry.' },
  Assistant: { icon: 'sparkles', about: 'Connect an AI model, or let your own AI app use this world.' },
  Data: { icon: 'database', about: 'Snapshots, sharing, the trash, and closing this world.' },
  Shortcuts: { icon: 'keyboard', about: 'Keyboard shortcuts that work anywhere in the app.' },
  Account: { icon: 'user', about: 'Who you are signed in as.' },
};

export interface SettingsProps {
  ctx: Context;
  section: string;
  setSection: (s: string) => void;
  close: () => void;
  theme: string;
  setTheme: (t: 'system' | 'light' | 'dark') => void;
  layout: string;
  setLayout: (m: 'Normal' | 'Spread' | 'Compact') => void;
  account: string | undefined;
  snapshot: () => void;
  publish: (() => void) | undefined;
  closeWorld: () => void;
  setPin: (d?: C.WorldDate) => void;
  tabs: string[];
}

function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="s-card">
      {title && <h3>{title}</h3>}
      {children}
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="s-row">
      <div className="s-text">
        <strong>{label}</strong>
        {hint && <span>{hint}</span>}
      </div>
      {children && <div className="s-ctl">{children}</div>}
    </div>
  );
}

function Segmented<T extends string>({
  name, label, value, options, onChange,
}: {
  name: string;
  label: string;
  value: string;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.value}>
          <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

export function SettingsPanel(p: SettingsProps) {
  const { ctx, section, setSection, close } = p;
  const can = ctx.can();
  const meta = META[section] ?? META.General!;
  return (
    <div className="s-shell">
      <div role="navigation" className="s-nav" aria-label="Settings sections">
        <span className="s-mark" style={{ ['--i' as string]: Math.max(0, SECTIONS.indexOf(section as never)) }} aria-hidden />
        {SECTIONS.map((s) => (
          <button key={s} aria-current={s === section ? 'page' : undefined} onClick={() => setSection(s)}>
            <Icon name={META[s]!.icon as never} /> {s}
          </button>
        ))}
      </div>
      <div className="s-main">
        <button className="s-close" title="Close settings" aria-label="Close settings" onClick={close}>
          <Icon name="close" />
        </button>
        <div className="s-page" key={section}>
          {ctx.error && <p role="alert">{ctx.error}</p>}
          <h2>{section}</h2>
          <p className="s-about">{meta.about}</p>
          {section === 'General' && (
            <>
              <Card title="Appearance">
                <Row label="Theme" hint="System follows your device setting.">
                  <Segmented
                    name="theme"
                    label="Theme"
                    value={p.theme}
                    onChange={p.setTheme}
                    options={[
                      { value: 'system', label: 'System' },
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]}
                  />
                </Row>
              </Card>
              <Card title="Layout">
                <Row label="Panel arrangement" hint="Normal balances panels, Spread gives the page more room, Compact fits more on screen.">
                  <Segmented
                    name="layout"
                    label="Layout"
                    value={p.layout}
                    onChange={p.setLayout}
                    options={(['Normal', 'Spread', 'Compact'] as const).map((value) => ({ value, label: value }))}
                  />
                </Row>
              </Card>
            </>
          )}
          {section === 'Calendar' && <CalendarSection {...p} />}
          {section === 'Types' && (can ? <div className="s-card s-types"><TypesEditor ctx={ctx} tabs={p.tabs} /></div> : <Card>You do not have permission to edit types.</Card>)}
          {section === 'Assistant' && (
            <div className="s-assistant">
              <AssistantSettings ctx={ctx} />
            </div>
          )}
          {section === 'Data' && <DataSection {...p} />}
          {section === 'Shortcuts' && (
            <Card>
              <table className="s-keys">
                <tbody>
                  {SHORTCUTS.map((k) => (
                    <tr key={k.action}>
                      <th scope="row">{k.action}</th>
                      <td>
                        {k.keys.split('·').map((alt, i) => (
                          <span key={i}>
                            {i > 0 && ' · '}
                            {alt.trim().split(/\s+/).map((key, j) => <kbd key={j}>{key}</kbd>)}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          {section === 'Account' && (
            <Card>
              <Row
                label={p.account ? 'Signed in' : 'Signed out'}
                hint={p.account ? 'Signed in to ' + p.account : 'Working locally. You are signed out.'}
              >
                <button onClick={p.closeWorld}>Close world and manage account</button>
              </Row>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function DataSection({ ctx, snapshot, publish, closeWorld, close }: SettingsProps) {
  const { world, run, visit, can } = ctx;
  const [trash, setTrash] = useState<TrashItem[]>([]);
  useEffect(() => {
    if (can()) run(async () => setTrash(await world.listTrash()));
  }, []);
  return (
    <>
      {can() && (
        <>
          <Card title="Backup and sharing">
            <Row label="Snapshots" hint="Save a restorable copy of the world as it is right now.">
              <button onClick={snapshot}>
                <Icon name="snapshot" /> Take snapshot
              </button>
            </Row>
            {publish && (
              <Row label="Share online" hint="Publish this world so players can open it.">
                <button data-publish onClick={publish}>
                  <Icon name="upload" /> Put online
                </button>
              </Row>
            )}
          </Card>
          <Card title="Trash">
            {trash.length ? (
              trash.map((item) => (
                <Row key={item.id} label={item.name}>
                  <button
                    onClick={() =>
                      run(async () => {
                        if (can()) {
                          await world.restoreEntity(item.id);
                          visit(item.id);
                          close();
                        }
                      })
                    }
                  >
                    <Icon name="return" /> Restore
                  </button>
                </Row>
              ))
            ) : (
              <p className="s-empty">Trash is empty</p>
            )}
          </Card>
        </>
      )}
      <Card title="Danger zone">
        <div className="s-danger">
          <Row label="Close world" hint="Saves and leaves this world. Unsaved tabs are closed; nothing is deleted.">
            <button className="danger" onClick={closeWorld}>Close world</button>
          </Row>
        </div>
      </Card>
    </>
  );
}

function CalendarSection({ ctx, setPin, close }: SettingsProps) {
  const { run, can } = ctx;
  const { index } = ctx.world;
  const cal = C.defaultCalendar(index);
  return (
    <>
      {cal && (
        <Card title="Current date">
          <DatePicker key={JSON.stringify(cal)} {...{ cal, ctx, setPin, close }} />
        </Card>
      )}
      {can() && (
        <>
          {cal && (
            <Card title="Calendar">
              <Row label="Default calendar" hint="Dates across the world are read and written with this calendar.">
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
              </Row>
              <CalendarRules key={JSON.stringify(cal)} cal={cal} ctx={ctx} />
            </Card>
          )}
          <Card>
            <details open={!cal}>
              <summary>
                <Icon name="plus" /> Add calendar
              </summary>
              <form
                className="s-form"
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
          </Card>
        </>
      )}
    </>
  );
}

function TypesEditor({ ctx, tabs }: { ctx: Context; tabs: string[] }) {
  const { world, run, can } = ctx;
  const { index } = world;
  const [type, setType] = useState(C.listTypes(index)[0]?.id ?? '');
  const [kind, setKind] = useState<C.FieldKind>('text');
  const t = C.getType(index, type);
  const types = C.listTypes(index);
  const targets = types.some((t) => t.id === C.MAP_TYPE)
    ? types
    : [...types, { id: C.MAP_TYPE, name: 'Map' }];
  return (
    <>
      <form
        className="s-form"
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
          <select aria-label="Edit type" className="s-pick" value={type} onChange={(e) => setType(e.target.value)}>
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
              <div key={f.id} className="s-field">
                <div className="s-field-main">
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
                    className="s-form"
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
            className="s-form s-add-field"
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
  close,
}: {
  cal: C.CalendarDef;
  ctx: Context;
  setPin: (d?: C.WorldDate) => void;
  close: () => void;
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
      close();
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
