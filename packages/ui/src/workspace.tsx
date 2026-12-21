import {tableView,type TableView} from '@worldstack/storage';
import {ViewAs} from './secrets.js';
import {Journal,RunPane,Sessions} from './sessions.js';
import {Notes} from './notes.js';
import type {Member} from '@worldstack/sync-client';
import { useEffect, useState, useRef, useReducer } from 'react';
import { flushSync } from 'react-dom';
import * as C from '@worldstack/core';
import type { Mirror, WorldStore } from '@worldstack/storage';
import type { WorldSync } from '@worldstack/sync-client';
import type { Run } from './index.js';
import { BattleMapView } from './battlemap.js';
import { Icon } from './icon.js';
import { Page } from './page.js';
import { SettingsPanel } from './settings.js';
import { Assistant, useMcp } from './assistant.js';
import { editable, openMenu, type MenuItem } from './menu.js';
import { History } from './undo.js';
import { ENTITY, dropTarget } from './drag.js';
import type { Doc } from 'yjs';
import { useRules } from './rules.js';
import type { AiPort, FetchImage, McpPort, RulesPort } from '@worldstack/ai';

interface Props {
  previewRef: {current:boolean};
  world: WorldStore;
  sync: WorldSync | undefined;
  run: Run;
  close: () => void;
  publish: (() => void) | undefined;
  theme: string;
  setTheme: (t: 'system' | 'light' | 'dark') => void;
  account: string | undefined;
  error: string;
  mirror: Mirror | undefined;
  ai: AiPort | undefined;
  mcp: McpPort | undefined;
  rules: RulesPort | undefined;
  fetchImage: FetchImage | undefined;
}
interface Viewing extends Props {
  audience: C.Audience;
  view: TableView;
  preview: boolean;
  members: Member[];
  setAudience: (v: C.Audience) => void;
  revision: number;
}
export interface Context extends Viewing {
  now: C.WorldDate | undefined;
  entries: C.IndexEntry[];
  can: (id?: string) => boolean;
  visit: (id: string, right?: boolean) => void;
  /** Adds a doc to app-wide undo; pages call it once they load an entity. */
  track: (doc: Doc) => void;
}
export function Workspace(props: Props) {
  const { world, sync, run, previewRef } = props;
  const [selected, select] = useState<C.Audience>();
  const [members, setMembers] = useState<Member[]>([]);
  const [revision, update] = useReducer((x) => x + 1, 0);
  const [, tick] = useReducer((x) => x + 1, 0);
  const [loaded, setLoaded] = useState<{ view: TableView; key: string; revision: number }>();
  const role = sync ? sync.role : 'owner';
  const manager = role === 'owner' || role === 'gm';
  const audience: C.Audience = manager
    ? (selected ?? { role })
    : role === 'player'
      ? { role, userId: sync!.userId }
      : { role: 'viewer' };
  const key = JSON.stringify([role, audience]);
  const preview = manager && !C.manager(audience);
  previewRef.current = preview;
  useEffect(() => {
    const off = world.onReplicaChange((name, u) => {
      if (u || name === 'assets') update();
    });
    const timer = setInterval(tick, 500);
    world.index.on('update', update);
    return () => {
      off();
      clearInterval(timer);
      world.index.off('update', update);
      previewRef.current = false;
    };
  }, [world]);
  // Pre-Plan 9 worlds stored GM-only values publicly; move them once, after sync has caught up so none are missed
  const settled = manager && world.access === 'readwrite' && (!sync || (sync.state === 'online' && sync.pending === 0));
  const moving = useRef<WorldStore | undefined>(undefined);
  useEffect(() => {
    if (!settled || moving.current === world) return;
    moving.current = world;
    run(async () => { if ((await world.moveGmValues()) > 0) update(); });
  }, [settled, world]);
  useEffect(() => {
    let live = true;
    if (role && ['owner', 'gm', 'viewer', 'player'].includes(role))
      run(async () => {
        const view = await tableView(world, audience);
        if (live) setLoaded({ view, key, revision });
      });
    return () => {
      live = false;
    };
  }, [world, key, revision]);
  useEffect(() => {
    if (!manager || !sync) return;
    let live = true;
    const refresh = () =>
      run(async () => {
        const m = await sync.members();
        if (live) setMembers(m);
      });
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [sync, role]);
  if (!role || loaded?.key !== key)
    return (
      <main>
        Checking permissions… <button onClick={props.close}>Close world</button>
      </main>
    );
  return (
    <WorkspaceView
      key={key}
      {...props}
      {...{ audience, preview, members, view: loaded.view, revision: loaded.revision }}
      setAudience={(v) => {
        previewRef.current = !C.manager(v);
        select(C.manager(v) ? undefined : v);
      }}
    />
  );
}
function WorkspaceView(props: Viewing) {
  const { world, sync, run, close, publish } = props;
  const {index} = props.view;
  const {revision,preview,members} = props;
  const meta = C.getWorldMeta(index);
  const [mode, setMode] = useState(localStorage[meta.id] ?? 'Normal');
  const [small, resize] = useState(innerWidth < 990);
  const layout = small ? 'Compact' : mode;
  const [nav, toggleNav] = useState(layout === 'Normal');
  const [links, toggleLinks] = useState(true);
  const [trail, setTrail] = useState<string[]>([]);
  const [selectedMap, setMap] = useState('');
  const [battles, setBattles] = useState<C.BattleMap[]>([]);
  const [battle, setBattle] = useState('');
  const [dest, setDest] = useState('');
  const [drawer, showDrawer] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [focus, setFocus] = useState(false);
  const [panel, setPanel] = useState('');
  const [assistant, showAssistant] = useState(false);
  const askBox = useRef<HTMLTextAreaElement>(null);
  const [alphabetical, sortByName] = useState(false);
  const [query, search] = useState('');
  const [hits, setHits] = useState<string[]>([]);
  const [tabs, setTabs] = useState<string[]>([]);
  const [left, setLeft] = useState('');
  const [right, setRight] = useState('');
  const [pin, setPin] = useState<C.WorldDate>();
  const [section, setSection] = useState('');
  const [newType, setNewType] = useState('');
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const history = useRef<History>(undefined);
  if (!history.current) {
    history.current = new History();
    history.current.track(world.index);
  }
  useEffect(() => () => history.current?.destroy(), []);
  const [saved, setSaved] = useState('');
  const searchBox = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const all = C.listEntries(index),
    types = C.listTypes(index);
  const campaign = C.campaignDate(index),
    cal = C.defaultCalendar(index);
  const restricted = !C.manager(props.audience);
  const now = restricted && (!campaign || (pin && pin.day > campaign.day)) ? campaign : (pin ?? campaign);
  const entries = all.filter((e) =>
    now ? C.existsAt(e, now.day, C.resolver(index)) : !restricted || !e.exists,
  );
  const can = (id?: string) =>
    !preview && !props.previewRef.current && world.health.ok &&
    world.access === 'readwrite' &&
    (!sync ||
      (['online', 'offline', 'connecting'].includes(sync.state) &&
        sync.canWrite(id ? 'entity/' + id : 'index')));
  const manager = can();
  const maps = entries.filter((e) => e.typeId === C.MAP_TYPE);
  const map = maps.find((e) => e.id === selectedMap) ?? maps[0];
  const previousMap = useRef(map?.id);
  useEffect(() => {
    const previous = previousMap.current;
    if (previous && previous !== map?.id && !tabs.includes(previous)) world.releaseEntity(previous);
    previousMap.current = map?.id;
  }, [map?.id, tabs, world]);
  // Battle maps are local rows, not Yjs docs, so the workspace holds the list and updates it after each write.
  useEffect(() => {
    let live = true;
    const load = () => run(async () => {
      if (restricted) return;
      const list = await world.listBattleMaps();
      if (live) setBattles(list);
    });
    load();
    // The table assistant edits battle maps directly.
    window.addEventListener('worldstack-battlemaps', load);
    return () => {
      live = false;
      window.removeEventListener('worldstack-battlemaps', load);
    };
  }, [world]);
  // GM screen only: players never get battle map controls, even for their own local copy.
  const local = !restricted && world.health.ok && world.access === 'readwrite';
  const active = battles.find((b) => b.id === battle);
  function saveBattle(next: C.BattleMap) {
    setBattles((list) => list.map((b) => (b.id === next.id ? next : b)));
    run(() => world.saveBattleMap(next));
  }
  function removeBattle(target: C.BattleMap) {
    if (!confirm(`Delete battle map "${target.name}"? This can't be undone.`)) return;
    run(async () => {
      await world.deleteBattleMap(target.id);
      setBattles((list) => list.filter((b) => b.id !== target.id));
      setBattle('');
    });
  }
  function matches(e: C.IndexEntry) {
    return !query || hits.includes(e.id);
  }
  const results = manager && query ? all : entries;
  const aud = props.audience;
  const mine = aud.role === 'player' ? C.pinned(results.filter(matches), aud).filter((e) => e.typeId !== C.MAP_TYPE && e.owners.includes(aud.userId)) : [];
  const own = sync ? sync.userId : 'local';
  const notable = !preview && aud.role !== 'viewer';
  const shared = notable && sync ? members.filter((m) => m.role === 'player' && m.notesShared && m.userId !== own) : [];
  const open = (to: string) => () => { setDest(to); setBattle(''); hideDrawer(); if (layout !== 'Normal') toggleNav(false); };
  // Keep the drawer mounted until its exit animation ends; reduced motion still runs a short fade.
  function hideDrawer() {
    setLeaving(true);
  }
  function morph(change: () => void) {
    if (!document.startViewTransition) return change();
    document.startViewTransition(() => flushSync(change));
  }
  function selectMap(id: string, path: string[] = []) {
    const back = path.indexOf(id);
    setTrail(back < 0 ? path : path.slice(0, back));
    setBattle('');
    setDest('');
    setMap(id);
    hideDrawer();
    if (layout !== 'Normal') toggleNav(false);
  }
  function visit(id: string, other = false) {
    if (C.getEntry(index, id)?.typeId === C.MAP_TYPE && entries.some((e) => e.id === id)) {
      selectMap(id);
    } else openPage(id, other);
  }
  function openPage(id: string, other = false) {
    setFocus(false);
    setLeaving(false);
    showDrawer(true);
    setTabs((prev) => (prev.includes(id) ? prev : [...prev, id]));
    if (other && left && !small) {
      setRight(id);
      setMode('Spread');
      toggleNav(false);
    } else setLeft(id);
    if (layout !== 'Normal') toggleNav(false);
  }
  const ctx: Context = { ...props, entries, now, can, visit, revision, track: (doc) => history.current?.track(doc) };
  const rules = useRules(ctx);
  useMcp(ctx, rules);
  function selectDate(date?: C.WorldDate) {
    if (restricted && date && (!campaign || date.day > campaign.day))
      throw Error('Choose the campaign date or earlier');
    setPin(date);
  }
  function dismiss(id: string) {
    const rest = tabs.filter((x) => x !== id);
    setTabs(rest);
    if (id === left) setLeft(rest.at(-1) ?? '');
    if (id === right) setRight('');
    if (!rest.length) hideDrawer();
    if (map?.id !== id) world.releaseEntity(id);
  }
  useEffect(() => {
    function size() {
      resize(innerWidth < 990);
    }
    window.addEventListener('resize', size);
    return () => {
      window.removeEventListener('resize', size);
    };
  }, [world]);
  useEffect(() => {
    localStorage[meta.id] = mode;
    toggleNav(layout === 'Normal');
  }, [mode, layout]);
  // The handler is rebuilt every render so it sees current tabs and permissions; the listener reads it through a ref.
  const keys = useRef<(e: KeyboardEvent) => void>(undefined);
  keys.current = (e) => {
    const modal = dialog.current?.open || settingsDialog.current?.open;
    if (e.key === 'Escape' && !modal) {
      setFocus(false);
      if (expanded) morph(() => setExpanded(false));
      else hideDrawer();
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    // Text fields and the page editor keep their own undo; elsewhere Ctrl Z undoes world edits.
    if ((key === 'z' || key === 'y') && !editable(e.target) && !modal) {
      e.preventDefault();
      if (key === 'y' || e.shiftKey) undoStep('redo');
      else undoStep('undo');
      return;
    }
    if (!preview && e.code === 'Space') {
      e.preventDefault();
      showAssistant(true);
      requestAnimationFrame(() => askBox.current?.focus());
    }
    if (key === 'k') {
      e.preventDefault();
      setFocus(false);
      setExpanded(false);
      toggleNav(true);
      requestAnimationFrame(() => searchBox.current?.focus());
    }
    if (key === 'n' && !e.shiftKey && manager && !modal) {
      e.preventDefault();
      newEntity();
    }
    if (key === 's') {
      e.preventDefault();
      save();
    }
    if (key === 'w' && drawer && left) {
      e.preventDefault();
      dismiss(left);
    }
    if (key === 'b') {
      e.preventDefault();
      toggleNav((n) => !n);
    }
    if (key === ',' && !preview) {
      e.preventDefault();
      openSettings('General');
    }
    const m = ['Normal', 'Spread', 'Compact'][Number(e.key) - 1];
    if (m) {
      e.preventDefault();
      setMode(m);
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current?.(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  const [toast, setToast] = useState('');
  function undoStep(which: 'undo' | 'redo') {
    if (!can()) return;
    const done = history.current?.[which]();
    setToast(done ? (which === 'undo' ? 'Undone' : 'Redone') : which === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
  }
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 1400);
    return () => clearTimeout(t);
  }, [toast]);
  function save() {
    if (preview) return;
    run(async () => {
      await world.flush();
      setSaved('Saved · ' + new Date().toLocaleTimeString());
    });
  }
  function newEntity(type = '') {
    setNewType(type);
    setPanel(types.length ? 'New entity' : '');
    if (!types.length) openSettings('Types');
  }
  function openSettings(s: string) {
    setSection(s);
  }
  useEffect(() => {
    let live = true;
    if (query)
      run(async () => {
        const rows = await (await tableView(world,props.audience,now?.day)).search(query);
        if (live) setHits(rows.map((r) => r.id));
      });
    return () => {
      live = false;
    };
  }, [query, manager, revision,now?.day]);
  useEffect(() => {
    if (panel) dialog.current?.showModal();
    else dialog.current?.close();
  }, [panel]);
  useEffect(() => {
    if (section) settingsDialog.current?.showModal();
    else settingsDialog.current?.close();
  }, [section]);
  function pane(id: string, second = false) {
    const permitted = restricted ? entries : all;
    const entry = permitted.find((e) => e.id === id);
    return (
      <section
        className="pane"
        data-drop={second ? 'Drop to compare' : 'Drop to open'}
        {...dropTarget((id, e) => {
          const key = e.dataTransfer.getData(ENTITY);
          const other = second || e.clientX > innerWidth * 0.7;
          if (tabs.includes(key)) openPage(key, other);
          else visit(id, other);
        })}
      >
        <div className="tabs">
          {tabs.map((t) => (
            <div key={t} className={id === t ? 'active' : ''}>
              <button
                data-entity={t}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/worldstack', t)}
                onClick={(e) => openPage(t, second || e.shiftKey)}
              >
                {t.startsWith('run:') ? 'Run · ' : ''}{permitted.find((e) => e.id === t.replace(/^run:/, ''))?.name ?? 'Unavailable'}
              </button>
              <button aria-label="Close tab" onClick={() => dismiss(t)}>
                ×
              </button>
            </div>
          ))}
        </div>
        {id.startsWith('run:') && manager && permitted.some((e) => e.id === id.slice(4)) ? (
          <RunPane key={id} ctx={ctx} id={id.slice(4)} exit={() => dismiss(id)} />
        ) : entry ? (
          <Page key={id+String(!!C.getEntry(world.index,id))} {...{ entry, ctx, dismiss, links: links && !second }} />
        ) : (
          <div className="empty">
            <h1>{second ? 'Facing page' : meta.name}</h1>
            <div className="ornament">✦</div>
            {second ? (
              'Shift-click an entry to compare pages.'
            ) : manager ? (
              <button className="primary" onClick={() => newEntity()}>
                {types.length ? 'New entity' : 'Add a type'}
              </button>
            ) : (
              'Choose an entry from the navigator.'
            )}
          </div>
        )}
      </section>
    );
  }
  if (sync && (!sync.role || ['revoked', 'rejected', 'stopped', 'sign-in-required'].includes(sync.state)))
    return (
      <main className="library">
        <h2>{sync.state}</h2>
        <p>{String(sync.error ?? 'Checking permissions…')}</p>
        <button onClick={close}>Close world</button>
      </main>
    );
  function removePin(pin: string, id: string) {
    run(async () => {
      if (!map || !can()) return;
      const gm = await world.named('entity/' + map.id + '/gm');
      const source = gm.getMap('map').has(pin) ? gm : await world.entity(map.id);
      const data = source.getMap<C.MapPin>('map');
      if (can() && data.get(pin)?.entityId === id) data.delete(pin);
    });
  }
  function trash(id: string) {
    run(async () => {
      if (can()) {
        await world.trashEntity(id);
        dismiss(id);
      }
    });
  }
  function closeOthers(id: string) {
    for (const t of tabs) if (t !== id && map?.id !== t) world.releaseEntity(t);
    setTabs([id]);
    setLeft(id);
    setRight('');
  }
  function focusSearch() {
    setFocus(false);
    setExpanded(false);
    toggleNav(true);
    requestAnimationFrame(() => searchBox.current?.focus());
  }
  function entityMenu(e: React.MouseEvent, id: string, pin?: string, tab?: boolean) {
    const subject = (manager ? all : entries).find((x) => x.id === id.replace(/^run:/, ''));
    if (!subject) return;
    openMenu(e, [
      { label: 'Open', icon: 'book', onSelect: () => (tab ? openPage(id) : visit(subject.id)) },
      subject.typeId === C.MAP_TYPE && { label: 'Map details', icon: 'edit', onSelect: () => openPage(subject.id) },
      left && left !== id && !small && { label: 'Open in Spread', icon: 'book-open', onSelect: () => openPage(id, true) },
      tab && { label: 'Close tab', icon: 'close', hint: 'Ctrl W', onSelect: () => dismiss(id) },
      tab && tabs.length > 1 && { label: 'Close other tabs', onSelect: () => closeOthers(id) },
      { label: 'Copy name', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(subject.name) },
      'separator',
      manager && pin && map && { label: 'Remove pin', icon: 'map-pin', onSelect: () => removePin(pin, subject.id) },
      manager && { label: 'Move to trash', icon: 'trash', danger: true, onSelect: () => trash(subject.id) },
    ], subject.name);
  }
  const general: (MenuItem | false)[] = [
    manager && { label: 'New entity', icon: 'plus', hint: 'Ctrl N', onSelect: () => newEntity() },
    manager && { label: 'New map', icon: 'map', onSelect: () => setPanel('New map') },
    { label: 'Search', icon: 'search', hint: 'Ctrl K', onSelect: focusSearch },
    'separator',
    manager && { label: 'Undo', icon: 'undo', hint: 'Ctrl Z', onSelect: () => undoStep('undo') },
    manager && { label: 'Redo', icon: 'redo', hint: 'Ctrl Shift Z', onSelect: () => undoStep('redo') },
    'separator',
    { label: nav ? 'Hide navigator' : 'Show navigator', icon: 'sidebar', hint: 'Ctrl B', onSelect: () => toggleNav(!nav) },
    !preview && { label: assistant ? 'Close assistant' : 'Open assistant', icon: 'sparkles', hint: 'Ctrl Space', onSelect: () => showAssistant(!assistant) },
    !preview && { label: 'Settings', icon: 'settings', hint: 'Ctrl ,', onSelect: () => openSettings('General') },
  ];
  const initial = [...meta.name.trim()][0]?.toUpperCase() ?? 'W';
  function setCampaign(day: number) {
    run(() => {
      if (!can()) return;
      C.setCampaignDate(world.index, { day, precision: 'day', circa: false });
      setPin(undefined);
    });
  }
  const day = now?.day ?? 0,
    center = campaign?.day ?? 0;
  return (
    <div
      onContextMenu={(e) => {
        if (editable(e.target)) return;
        const target = (e.target as Element).closest<HTMLElement>('[data-entity]');
        if (target?.dataset.entity) entityMenu(e, target.dataset.entity, target.dataset.pin, !!target.closest('.tabs'));
        else openMenu(e, general);
      }}
      className={'desk ' + layout + (nav ? '' : ' collapsed') + (focus ? ' focused' : '') + (assistant && !preview ? ' docked' : '')}
    >
      <nav aria-label="World navigator" inert={expanded}>
        <header>
          <button onClick={close} title="Close world" className="seal">
            {initial}
          </button>
          <h2 title={meta.name} className={meta.name.length > 22 ? 'long' : meta.name.length > 13 ? 'longish' : ''}>{meta.name}</h2>
          <button
            title={nav ? 'Hide navigator' : 'Navigator'}
            aria-expanded={nav}
            onClick={() => toggleNav(!nav)}
          >
            <Icon name="sidebar" />
          </button>
        </header>
        <ViewAs ctx={ctx}/>
        <label className="search">
          <Icon name="search" />
          <input
            ref={searchBox}
            placeholder="Search entities"
            aria-label="Search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <kbd>Ctrl K</kbd>
        </label>
        {manager && (
          <div className="row actions">
            <button className="primary" title="New entity (Ctrl N)" onClick={() => newEntity()}>
              <Icon name="plus" />
              New entity
            </button>
            <button onClick={() => openSettings('Types')}>
              <Icon name="types" /> Types
            </button>
          </div>
        )}
        <div className="tree">
          {query && <small>Visible at viewing date</small>}
          <div className="row section-label">
            <small>Table</small>
          </div>
          <button aria-pressed={dest === 'sessions'} onClick={() => { setDest('sessions'); setBattle(''); hideDrawer(); if (layout !== 'Normal') toggleNav(false); }}>
            <Icon name="book-open" /> <span>Sessions</span>
          </button>
          <button aria-pressed={dest === 'journal'} onClick={() => { setDest('journal'); setBattle(''); hideDrawer(); if (layout !== 'Normal') toggleNav(false); }}>
            <Icon name="book" /> <span>Journal</span>
          </button>
          {notable && (
            <button aria-pressed={dest === 'notes'} onClick={open('notes')}>
              <Icon name="book" /> <span>Notes</span>
            </button>
          )}
          {shared.length > 0 && <small>Player notes</small>}
          {shared.map((m) => (
            <button key={m.userId} aria-pressed={dest === 'notes/' + m.userId} onClick={open('notes/' + m.userId)}>
              <span>{m.username}</span>
            </button>
          ))}
          <div className="row section-label">
            <small>Maps</small>
            {manager && (
              <button title="New map" onClick={() => setPanel('New map')}>
                <Icon name="plus" />
              </button>
            )}
          </div>
          {results
            .filter((e) => e.typeId === C.MAP_TYPE && matches(e))
            .map((e) => (
              <button
                data-entity={e.id} draggable
                key={e.id}
                className={map?.id === e.id ? 'active' : ''}
                onClick={() => visit(e.id)}
              >
                <Icon name="map" />
                <span>{e.name}</span>
                {!C.getEntry(world.index,e.id) && <small>{restricted?'Known to you':'🔒 Secret'}</small>}
              </button>
            ))}
          {!maps.length && !query && <p>No maps yet</p>}
          <div className="row section-label">
            <small>Battle maps</small>
            {local && (
              <button title="New battle map" onClick={() => setPanel('New battle map')}>
                <Icon name="plus" />
              </button>
            )}
          </div>
          {battles
            .filter((b) => !query || b.name.toLowerCase().includes(query.toLowerCase()))
            .map((b) => (
              <button
                key={b.id}
                className={active?.id === b.id ? 'active' : ''}
                onClick={() => {
                  setBattle(b.id);
                  setDest('');
                  hideDrawer();
                  if (layout !== 'Normal') toggleNav(false);
                }}
              >
                <Icon name="shield" />
                {b.name}
              </button>
            ))}
          <div className="section-label">
            <small>Entities</small>
            <button
              title="Sort entities by name"
              aria-pressed={alphabetical}
              onClick={() => sortByName(!alphabetical)}
            >
              A–Z
            </button>
          </div>
          {mine.length > 0 && (
            <details open>
              <summary>
                Your characters
                <span className="space" />
                <span>{mine.length}</span>
              </summary>
              {mine.map((e) => (
                <button data-entity={e.id} draggable key={e.id} onClick={(ev) => visit(e.id, ev.shiftKey)}>
                  <span>{e.name}</span>
                </button>
              ))}
            </details>
          )}
          {types
            .filter((t) => t.id !== C.MAP_TYPE)
            .map((t) => {
              const group = results.filter((e) => e.typeId === t.id && matches(e) && !mine.includes(e));
              if (alphabetical) group.sort((a, b) => a.name.localeCompare(b.name));
              if (query && !group.length) return null;
              return (
                <details open key={t.id}>
                  <summary
                    onContextMenu={(e) =>
                      openMenu(e, [
                        manager && { label: 'New ' + t.name, icon: 'plus', onSelect: () => newEntity(t.id) },
                        { label: alphabetical ? 'Sort by date added' : 'Sort A–Z', icon: 'list', onSelect: () => sortByName(!alphabetical) },
                        { label: 'Collapse all groups', icon: 'shrink', onSelect: () => document.querySelectorAll<HTMLDetailsElement>('.tree details').forEach((d) => (d.open = false)) },
                        { label: 'Expand all groups', icon: 'expand', onSelect: () => document.querySelectorAll<HTMLDetailsElement>('.tree details').forEach((d) => (d.open = true)) },
                        manager && 'separator',
                        manager && { label: 'Edit ' + t.name + ' type', icon: 'types', onSelect: () => openSettings('Types') },
                      ], t.name)
                    }
                  >
                    <Icon name={t.icon} />
                    {t.name}
                    <span className="space" />
                    <span>{group.length}</span>
                    <Icon name="down" />
                  </summary>
                  {group.map((e) => (
                    <button
                      data-entity={e.id} draggable
                      key={e.id}
                      className={drawer && e.id === left ? 'active' : ''}
                      onClick={(ev) => visit(e.id, ev.shiftKey)}
                    >
                      <Icon name={t.icon} /> <span>{e.name}</span>
                      {!C.getEntry(world.index,e.id) && <small>{restricted?'Known to you':'🔒 Secret'}</small>}
                    </button>
                  ))}
                </details>
              );
            })}
        </div>
        {!preview && <div className="preferences">
          <button data-world title="Settings" onClick={() => openSettings('General')}>
            <Icon name="settings" />
            <span>Settings</span>
          </button>
          <button title="Account" onClick={() => openSettings('Account')}>
            <Icon name="user" />
            <span>Account</span>
          </button>
        </div>}
        <footer>
          {!world.health.ok ? (
            <strong role="alert">Save failed · {String(world.health.error)}</strong>
          ) : sync ? (
            <>
              {sync.role} · {sync.state} · {sync.pending} pending documents {String(sync.error ?? '')}{' '}
              {sync.missingAssets.length || ''}
            </>
          ) : world.access === 'readonly' ? (
            'Read only'
          ) : (
            'Local world'
          )}
          {!preview && props.mirror?.problems.size ? (
            <span
              role="status"
              title={[...props.mirror.problems].map(([path, problems]) => `${path}: ${problems.join('; ')}`).join('\n')}
            >
              {' '}
              · {props.mirror.problems.size} Markdown {props.mirror.problems.size === 1 ? 'file' : 'files'} not imported
            </span>
          ) : null}
          <span className="space" />
          {saved}
          {!preview && <button title="Save (Ctrl S)" onClick={save}>
            <Icon name="save" /> {world.health.ok ? 'Save' : 'Retry save'}
          </button>}
        </footer>
      </nav>
      <main
        className="canvas"
        inert={drawer && !leaving && (expanded || layout === 'Spread')}
        data-drop="Drop to open"
        {...dropTarget((id) => visit(id))}
      >
        {cal && (!restricted || campaign) && (
          <div
            className="timeline"
            onContextMenu={(e) =>
              !editable(e.target) && openMenu(e, [
                !preview && { label: 'Open calendar', icon: 'calendar', onSelect: () => openSettings('Calendar') },
                pin && { label: 'Return to campaign date', icon: 'return', onSelect: () => setPin(undefined) },
                manager && 'separator',
                manager && { label: 'Advance campaign 1 day', icon: 'next', onSelect: () => setCampaign(center + 1) },
                manager && pin && { label: 'Make this the campaign date', icon: 'save', onSelect: () => setCampaign(day) },
              ], now && cal ? C.formatDate(cal, now) : 'Timeline')
            }
          >
            <button disabled={preview} className="current-date" title="Open calendar" onClick={() => openSettings('Calendar')}>
              <Icon name="calendar" />
              {now ? C.formatDate(cal, now) : 'Set date'}
              <Icon name="down" />
            </button>
            <input
              aria-label="Viewing date"
              type="range"
              min={Math.min(day, center - 365)}
              max={restricted ? center : Math.max(day, center + 365)}
              value={day}
              onChange={(e) => setPin({ day: e.target.valueAsNumber, precision: 'day', circa: false })}
            />
            <button
              className="return"
              aria-label="Return to campaign"
              title="Return to campaign"
              disabled={!pin}
              onClick={() => setPin(undefined)}
            >
              <Icon name="return" />
            </button>
            {manager && (
              <div className="timeline-actions">
                <button onClick={() => setCampaign(center + 1)}>
                  <Icon name="next" />
                  Advance Campaign 1 Day
                </button>
                <button onClick={() => (pin ? setCampaign(day) : openSettings('Calendar'))}>
                  <Icon name="calendar" />
                  Set Campaign Date
                </button>
              </div>
            )}
          </div>
        )}
        {!preview && (
          <button
            className={'floating assistant-toggle' + (assistant ? ' on' : '')}
            title={assistant ? 'Close assistant' : 'Assistant (Ctrl Space)'}
            aria-pressed={assistant}
            onClick={() => showAssistant(!assistant)}
          >
            <Icon name="sparkles" />
          </button>
        )}
        <button
          className="floating fullscreen"
          title={focus ? 'Exit fullscreen' : 'Fullscreen map'}
          onClick={() => {
            hideDrawer();
            setFocus(!focus);
          }}
        >
          <Icon name={focus ? 'shrink' : 'expand'} />
        </button>
        {dest === 'sessions' ? (
          <Sessions ctx={ctx} />
        ) : dest === 'journal' ? (
          <Journal ctx={ctx} />
        ) : notable && dest.startsWith('notes') ? (
          <Notes key={dest} ctx={ctx} userId={dest === 'notes' ? own : dest.slice(6)} />
        ) : active ? (
          <BattleMapView key={active.id} ctx={ctx} map={active} save={saveBattle} remove={() => removeBattle(active)} />
        ) : map ? (
          <>
            <Page key={map.id+String(!!C.getEntry(world.index,map.id))} entry={map} ctx={{ ...ctx, visit: (id) =>
              maps.some(e => e.id === id) ? selectMap(id, [...trail, map.id]) : visit(id)
            }} dismiss={dismiss} links={false} canvas />
            <div className="floating map-name map-trail" role="group" aria-label="Map breadcrumbs">
              {trail.map(id => {
                const parent = maps.find(e => e.id === id);
                return parent && <button key={id} onClick={() => selectMap(id, trail)}>{parent.name} ›</button>;
              })}
              <button data-entity={map.id} draggable title="Map details" onClick={() => openPage(map.id)}>
                <Icon name="map" />
                {map.name}
              </button>
            </div>
          </>
        ) : (
          <div className="empty">
            <svg width="86" height="86" viewBox="-50 -50 100 100" aria-hidden="true">
              <g fill="none" stroke="currentColor">
                <circle r="33" />
                <circle r="29" strokeDasharray="1 3" />
                {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
                  <g key={angle} transform={'rotate(' + angle + ') scale(' + (angle % 90 ? 0.65 : 1) + ')'}>
                    <path d="M-7 0 0-46 7 0Z" fill="var(--bg)" />
                    <path d="M0 0V-46L7 0" fill="currentColor" />
                  </g>
                ))}
                <circle r="5" fill="var(--gold)" />
              </g>
            </svg>
            <h1>{meta.name}</h1>
            <p>{manager ? 'Add a map to start placing your entities.' : 'No map available for this date.'}</p>
            {manager && (
              <button className="primary" onClick={() => setPanel('New map')}>
                <Icon name="map" />
                Add map
              </button>
            )}
          </div>
        )}
      </main>
      {assistant && !preview && <div className="assistant-dock"><Assistant
          ctx={ctx}
          close={() => showAssistant(false)}
          focusRef={askBox}
          extend={rules}
          placed={(map) => {
            setBattles((list) => [...list, map].sort((a, b) => a.name.localeCompare(b.name)));
            setBattle(map.id);
            hideDrawer();
          }}
        /></div>}
      {drawer && (
        <section
          className={'drawer' + (expanded ? ' expanded' : '') + (leaving ? ' leaving' : '')}
          aria-label="Entity details"
          inert={leaving}
          onAnimationEnd={(e) => {
            if (e.target !== e.currentTarget || !leaving) return;
            showDrawer(false);
            setLeaving(false);
            setExpanded(false);
          }}
        >
          <div
            className="row drawer-tools"
            onContextMenu={(e) =>
              openMenu(e, [
                { label: links ? 'Hide links' : 'Show links', icon: 'link', onSelect: () => toggleLinks(!links) },
                { label: expanded ? 'Restore panel' : 'Fullscreen entity', icon: expanded ? 'shrink' : 'expand', onSelect: () => morph(() => setExpanded(!expanded)) },
                layout === 'Spread' ? { label: 'Single page', icon: 'book', onSelect: () => setMode('Normal') } : !small && { label: 'Two pages (Spread)', icon: 'book-open', onSelect: () => setMode('Spread') },
                tabs.length > 1 && left && { label: 'Close other tabs', onSelect: () => closeOthers(left) },
                'separator',
                { label: 'Close panel', icon: 'close', hint: 'Esc', onSelect: hideDrawer },
              ])
            }
          >
            <button aria-pressed={links} onClick={() => toggleLinks(!links)}>
              <Icon name="link" /> Links
            </button>
            {layout === 'Spread' && <button onClick={() => setMode('Normal')}>Single page</button>}
            <span className="space" />
            <button
              title={expanded ? 'Restore panel' : 'Fullscreen entity'}
              onClick={() => morph(() => setExpanded(!expanded))}
            >
              <Icon name={expanded ? 'shrink' : 'expand'} />
            </button>
            <button title="Close panel" onClick={hideDrawer}>
              <Icon name="close" />
            </button>
          </div>
          <div className="pages">
            {pane(left)}
            {layout === 'Spread' && pane(right, true)}
          </div>
        </section>
      )}
      {toast && <div className="toast" role="status" key={toast + Date.now()}>{toast}</div>}
      <dialog className="settings-dialog" ref={settingsDialog} onClose={() => setSection('')}>
        {section && (
          <SettingsPanel
            {...{ ctx, section, setSection, theme: props.theme, setTheme: props.setTheme, account: props.account, publish }}
            close={() => setSection('')}
            layout={mode}
            setLayout={setMode}
            snapshot={() =>
              run(async () => {
                await world.flush();
                setSaved('Snapshot ' + (await world.snapshot()));
                setSection('');
              })
            }
            closeWorld={() => {
              setSection('');
              close();
            }}
            setPin={selectDate}
            tabs={map ? [...tabs, map.id] : tabs}
          />
        )}
      </dialog>
      <dialog ref={dialog} onClose={() => setPanel('')}>
        <div className="row">
          <h2>{panel}</h2>
          <button title="Close" aria-label="Close" className="icon-button" onClick={() => setPanel('')}><Icon name="close" /></button>
        </div>
        {props.error && <p role="alert">{props.error}</p>}
        {(panel === 'New entity' || panel === 'New map') && manager && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              run(async () => {
                if (!can()) return;
                const type = String(f.get('type'));
                if (type === C.MAP_TYPE) C.ensureMapType(world.index);
                const doc = await world.createTableEntity(type, String(f.get('name')));
                if (now && C.getType(index, type)?.name === 'Event')
                  C.setExistence(props.view.gm!, doc, { from: now });
                const id = C.entityMeta(doc).id;
                if (type === C.MAP_TYPE) selectMap(id);
                else openPage(id);
                setPanel('');
              });
            }}
          >
            <select
              name="type"
              aria-label="Type"
              hidden={panel === 'New map'}
              defaultValue={panel === 'New map' ? C.MAP_TYPE : newType || undefined}
            >
              {types.filter((t) => t.id !== C.SESSION_TYPE).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id === C.MAP_TYPE && types.some((other) => other.id !== t.id && other.name === t.name)
                    ? t.name + ' (interactive)'
                    : t.name}
                </option>
              ))}
              {!types.some((t) => t.id === C.MAP_TYPE) && (
                <option value={C.MAP_TYPE}>
                  {types.some((t) => t.name === 'Map') ? 'Map (interactive)' : 'Map'}
                </option>
              )}
            </select>
            <input
              required
              autoFocus
              name="name"
              placeholder={panel === 'New map' ? 'Map name' : 'Entity name'}
            />
            <button className="primary">{panel === 'New map' ? 'Create map' : 'Create entity'}</button>
          </form>
        )}
        {panel === 'New battle map' && local && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const file = f.get('image');
              run(async () => {
                if (!(file instanceof File) || !/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024)
                  throw Error('Choose a PNG, JPEG or WebP up to 16 MiB');
                const url = URL.createObjectURL(file);
                try {
                  const image = new Image();
                  image.src = url;
                  await image.decode();
                } finally {
                  URL.revokeObjectURL(url);
                }
                const hash = await world.putAsset(new Uint8Array(await file.arrayBuffer()), file.type.slice(6));
                const created: C.BattleMap = {
                  id: C.newId(), name: String(f.get('name')).trim(), image: hash, tags: [], grid: null, tokens: [],
                };
                await world.saveBattleMap(created);
                setBattles((list) => [...list, created].sort((a, b) => a.name.localeCompare(b.name)));
                setBattle(created.id);
                setPanel('');
              });
            }}
          >
            <p>Kept on this computer only. Players never see battle maps.</p>
            <input required autoFocus name="name" maxLength={200} placeholder="Battle map name" />
            <label>
              Image
              <input required type="file" name="image" aria-label="Battle map image" accept="image/png,image/jpeg,image/webp" />
            </label>
            <button className="primary">Create battle map</button>
          </form>
        )}
      </dialog>
    </div>
  );
}
