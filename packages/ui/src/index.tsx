import { useEffect, useRef, useState } from 'react';
import { WorldStore, type Mirror, type Platform } from '@worldstack/storage';
import * as C from '@worldstack/core';
import {
  Session,
  WorldSync,
  download,
  makeLocalCopy,
  putOnline,
  type Keychain,
} from '@worldstack/sync-client';
import type { AiPort, FetchImage, McpPort, RulesPort } from '@worldstack/ai';
import { Icon } from './icon.js';
import { Workspace } from './workspace.js';
import '@fontsource-variable/inter';
import '@fontsource-variable/lora';
import '@fontsource-variable/cinzel';
import './style.css';
import './assistant.css';
import './settings.css';
import './views.css';
import { ContextMenuHost } from './menu.js';
import { installEntityDrag } from './drag.js';

interface Shell {
  platform: Platform;
  choose: () => Promise<string | null>;
  onClose: (fn: () => Promise<void>) => Promise<() => void>;
  keychain: Keychain;
  send: (url: string, init: RequestInit) => Promise<Response>;
  ai?: AiPort | undefined;
  mcp?: McpPort | undefined;
  rules?: RulesPort | undefined;
  fetchImage?: FetchImage | undefined;
}
export type Run = (work: () => unknown) => void;
export function App({ platform, choose, onClose, keychain, send, ai, mcp, rules, fetchImage }: Shell) {
  const [world, setWorld] = useState<WorldStore>();
  const [sync, setSync] = useState<WorldSync>();
  const [session, setSession] = useState<Session>();
  const [remote, setRemote] = useState<{ name: string; id: string; role: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState(localStorage.theme ?? 'system');
  const preview = useRef(false);
  const [mirror, setMirror] = useState<Mirror>();
  const liveSync = useRef(sync);
  liveSync.current = sync;
  const pending = useRef(new Set<Promise<unknown>>());
  useEffect(installEntityDrag, []);
  const run: Run = (work) => {
    setError('');
    const task = Promise.resolve()
      .then(work)
      .catch((e) => setError(String(e)))
      .finally(() => pending.current.delete(task));
    pending.current.add(task);
  };
  async function exclusive(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }
  async function close() {
    if (!world) return;
    await world.flush();
    await mirror?.stop(); // before the world closes: a write may be in progress
    sync?.stop();
    await world.close();
    setWorld(undefined);
    setSync(undefined);
  }
  const shutdown = useRef(async () => {});
  shutdown.current = async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setBusy(true);
    try {
      while (pending.current.size) await Promise.all([...pending.current]);
      await close();
      await session?.close();
    } catch (e) {
      setError(String(e));
      setBusy(false);
      throw e;
    }
  };
  useEffect(() => {
    const off = onClose(() => shutdown.current());
    const media = matchMedia('(prefers-color-scheme: dark)');
    function apply() {
      document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
      localStorage.theme = theme;
    }
    apply();
    media.addEventListener('change', apply);
    return () => {
      void off.then((f) => f());
      media.removeEventListener('change', apply);
    };
  }, [theme]);
  // the Markdown mirror (plan 7): files follow the world, and edits to them come back on focus and every 5 s
  useEffect(() => {
    if (!world) return;
    const m = world.mirror({
      audience: () => {
        const s = liveSync.current;
        if (preview.current || (s && (!s.role || !['online','offline','connecting'].includes(s.state)))) return;
        return s?.role === 'player' ? {role:'player',userId:s.userId} : {role:s?.role ?? 'owner'};
      },
      canWrite: (id) => {
        const s = liveSync.current;
        return world.access === 'readwrite' && (!s || s.canWrite(id ? 'entity/' + id : 'index'));
      },
      onError: (e) => setError(String(e)),
    });
    setMirror(m);
    const scan = () => void m.scan().catch((e: unknown) => setError(String(e)));
    void m.start().catch((e: unknown) => setError(String(e)));
    const timer = setInterval(scan, 5000);
    addEventListener('focus', scan);
    return () => {
      clearInterval(timer);
      removeEventListener('focus', scan);
      void m.stop();
      setMirror(undefined);
    };
  }, [world]);
  async function open(dir: string) {
    const store = await WorldStore.open(dir, platform, { snapshotOnOpen: false });
    try {
      const binding = await store.syncBinding();
      if (binding?.startsWith('rejected:'))
        throw Error('Rejected cache. Download a fresh copy or recover a snapshot.');
      if (binding) {
        if (!session) throw Error('Connect to the original account before opening this cache.');
        setSync(await WorldSync.attach(session, store));
      }
      if (store.access === 'readwrite') {
        if (!binding) C.restoreLinkRestrictions(store.index);
        await store.snapshot();
        await store.pruneSnapshots();
      }
      setWorld(store);
    } catch (e) {
      await store.close();
      setSync(undefined);
      throw e;
    }
  }
  async function list(s: Session) {
    const r = await s.request('/api/worlds');
    if (!r.ok) throw Error('World list unavailable');
    const items = await r.json();
    if (
      !Array.isArray(items) ||
      items.some((w) => typeof w?.name !== 'string' || typeof w.id !== 'string' || typeof w.role !== 'string')
    )
      throw Error('Invalid world list');
    setRemote(items);
  }
  const [invite, setInvite] = useState('');
  const [snapshots, setSnapshots] = useState<string[]>([]);
  const [source, setSource] = useState('');
  const themeMenu = (
    <select aria-label="Theme" value={theme} onChange={(e) => setTheme(e.target.value)}>
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );
  return (
    <>
      <ContextMenuHost />
      {error && (
        <div role="alert">
          {error} <button onClick={() => setError('')}>Dismiss</button>
        </div>
      )}
      <div inert={busy} aria-busy={busy}>
        {world ? (
          <Workspace previewRef={preview}
            account={session?.origin}
            {...{ world, sync, run, theme, setTheme, error, mirror, ai, mcp, rules, fetchImage }}
            close={() => run(() => exclusive(close))}
            publish={
              session && !sync
                ? () =>
                    run(() =>
                      exclusive(async () => {
                        try {
                          setSync(await putOnline(session, world));
                        } catch (e) {
                          if (await world.syncBinding()) await close();
                          throw e;
                        }
                      }),
                    )
                : undefined
            }
          />
        ) : (
          <main className="library">
            <div className="row">
              <strong className="seal">W</strong>
              <h1>WorldStack</h1>
              {themeMenu}
            </div>
            <div className="ornament">✦</div>
            <section>
              <h2>Local worlds</h2>
              <button
                className="primary"
                onClick={() =>
                  run(() =>
                    exclusive(async () => {
                      const p = await choose();
                      if (p) await open(p);
                    }),
                  )
                }
              >
                <Icon name="book-open" /> Open world folder
              </button>
              <details>
                <summary>
                  <Icon name="plus" /> Create a world
                </summary>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    run(() =>
                      exclusive(async () => {
                        const p = await choose();
                        if (!p) return;
                        const w = await WorldStore.create(p, { name: String(f.get('name')) }, platform);
                        setWorld(w);
                        if (f.has('templates')) C.installDefaultTemplates(w.index);
                        const template = C.CALENDAR_TEMPLATES[Number(f.get('calendar'))];
                        if (template) {
                          C.addCalendar(w.index, template);
                          C.setCampaignDate(w.index, { day: 0, precision: 'day', circa: false });
                        }
                        await w.flush();
                      }),
                    );
                  }}
                >
                  <input required name="name" placeholder="World name" aria-label="World name" />
                  <label>
                    <input type="checkbox" name="templates" defaultChecked /> Include starter types
                  </label>
                  <select name="calendar" aria-label="Calendar">
                    {C.CALENDAR_TEMPLATES.map((t, i) => (
                      <option key={i} value={i}>
                        {t.name}
                      </option>
                    ))}
                    <option value="-1">No calendar</option>
                  </select>
                  <button>Choose folder and create</button>
                </form>
              </details>
              <details>
                <summary>
                  <Icon name="return" /> Recover a snapshot
                </summary>
                <button
                  onClick={() =>
                    run(async () => {
                      const p = await choose();
                      if (p) {
                        const names = (await platform.fs.readdir(p + '/.worldstack/snapshots'))
                          .filter((n) => n.endsWith('.sqlite'))
                          .sort()
                          .reverse();
                        setSource(p);
                        setSnapshots(names);
                      }
                    })
                  }
                >
                  Choose source folder
                </button>
                {source && !snapshots.length && <p>No snapshots found</p>}
                {snapshots.map((n) => (
                  <div key={n}>
                    <button
                      onClick={() =>
                        run(() =>
                          exclusive(async () => {
                            const p = await choose();
                            if (p) setWorld(await WorldStore.restoreSnapshot(source, n, p, platform));
                          }),
                        )
                      }
                    >
                      Restore {n} to new folder
                    </button>
                  </div>
                ))}
              </details>
            </section>
            <section>
              <h2>Server</h2>
              {!session ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    run(() =>
                      exclusive(async () => {
                        const server = String(f.get('server'));
                        const credentials = {
                          username: String(f.get('username')),
                          password: String(f.get('password')),
                        };
                        const digest = await crypto.subtle.digest(
                          'SHA-256',
                          new TextEncoder().encode(credentials.username),
                        );
                        const account = Array.from(new Uint8Array(digest), (n) =>
                          n.toString(16).padStart(2, '0'),
                        ).join('');
                        const s = await Session.open(server, account, keychain, send);
                        if (s.status === 'signed-in' && f.has('signup'))
                          throw Error('Already signed in. Clear Register to resume.');
                        if (s.status !== 'signed-in') {
                          if (f.has('signup'))
                            await s.register({
                              ...credentials,
                              ...(f.get('invite') ? { invite: String(f.get('invite')) } : {}),
                              ...(f.get('setup') ? { setupToken: String(f.get('setup')) } : {}),
                            });
                          else await s.login(credentials);
                        }
                        localStorage.server = s.origin;
                        setSession(s);
                        await list(s);
                      }),
                    );
                  }}
                >
                  <input
                    type="url"
                    required
                    name="server"
                    placeholder="https://server.example"
                    defaultValue={localStorage.server}
                  />
                  <input required name="username" placeholder="Username" autoComplete="username" />
                  <input
                    type="password"
                    name="password"
                    placeholder="Password"
                    autoComplete="current-password"
                  />
                  <details>
                    <summary>New account</summary>
                    <label>
                      <input type="checkbox" name="signup" /> Register
                    </label>
                    <input name="invite" placeholder="Invite token" />
                    <input name="setup" type="password" placeholder="First admin setup token" />
                  </details>
                  <button>Sign in or resume</button>
                </form>
              ) : (
                <>
                  <p>{session.origin}</p>
                  {invite && (
                    <label>
                      Single-use invite token
                      <input readOnly value={invite} onFocus={(e) => e.target.select()} />
                    </label>
                  )}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const token = new FormData(e.currentTarget).get('token');
                      run(async () => {
                        const r = await session.request('/api/invites/accept', {
                          method: 'POST',
                          headers: { 'content-type': 'application/json' },
                          body: JSON.stringify({ token }),
                        });
                        if (!r.ok) throw Error('Invite unavailable');
                        await list(session);
                      });
                    }}
                  >
                    <input name="token" required placeholder="Invite token" />
                    <button>Join world</button>
                  </form>
                  {remote.map((w) => (
                    <p key={w.id}>
                      {w.name} · {w.role}
                      {w.role === 'owner' && (
                        <select
                          value=""
                          aria-label={'Invite to ' + w.name}
                          onChange={(e) => {
                            const role = e.target.value;
                            run(async () => {
                              const r = await session.request(
                                '/api/worlds/' + encodeURIComponent(w.id) + '/invites',
                                {
                                  method: 'POST',
                                  headers: { 'content-type': 'application/json' },
                                  body: JSON.stringify({ role }),
                                },
                              );
                              if (!r.ok) throw Error('Invite could not be created');
                              const { token } = await r.json();
                              if (typeof token !== 'string') throw Error('Invalid invite');
                              setInvite(token);
                            });
                          }}
                        >
                          <option disabled value="">
                            Invite…
                          </option>
                          <option value="viewer">Viewer</option>
                          <option value="player">Player</option>
                          <option value="gm">GM</option>
                        </select>
                      )}
                      {['Download', 'Independent copy'].map((label, i) => (
                        <button
                          key={i}
                          onClick={() =>
                            run(() =>
                              exclusive(async () => {
                                const p = await choose();
                                if (!p) return;
                                if (i) setWorld(await makeLocalCopy(session, w.id, p, platform));
                                else {
                                  const live = await download(session, w.id, p, platform);
                                  setSync(live);
                                  setWorld(live.store);
                                }
                              }),
                            )
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </p>
                  ))}
                  <button onClick={() => run(() => list(session))}>Refresh</button>
                  <button
                    onClick={() =>
                      run(async () => {
                        await session.close();
                        setSession(undefined);
                        setRemote([]);
                        setInvite('');
                      })
                    }
                  >
                    Disconnect
                  </button>
                  <button
                    onClick={() =>
                      run(async () => {
                        await session.signOutEverywhere();
                        await session.close();
                        setSession(undefined);
                        setRemote([]);
                        setInvite('');
                      })
                    }
                  >
                    Sign out everywhere
                  </button>
                </>
              )}
            </section>
          </main>
        )}
      </div>
    </>
  );
}
