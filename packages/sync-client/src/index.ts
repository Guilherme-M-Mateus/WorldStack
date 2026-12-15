interface Tokens {
  accessToken: string;
  refreshToken: string;
  accessExpires: number;
}
export type Entry = { userId: string } & (Tokens | { accessToken?: never });
export interface Keychain {
  read(key: string): Promise<Entry | undefined>;
  /** Atomically replace one entry. The desktop grants each slot to one window at a time. */
  write(key: string, value: Entry): Promise<void>;
}
interface Credentials { username: string; password: string }
interface Joined { worldId: string; role: 'gm' | 'player' | 'viewer' }
type Send = (url: string, init: RequestInit) => Promise<Response>;

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
function valid(t: Partial<Tokens>): t is Tokens {
  return typeof t.accessToken === 'string' && tokenPattern.test(t.accessToken)
    && typeof t.refreshToken === 'string' && tokenPattern.test(t.refreshToken)
    && t.refreshToken !== t.accessToken && Number.isSafeInteger(t.accessExpires);
}

async function parse(response: Response, expected?: string) {
  if (!response.ok) throw Error('HTTP ' + response.status);
  const data = await response.json().catch(() => null);
  const userId = data?.user?.id;
  const joined: Joined | undefined = data?.joined;
  if (typeof userId !== 'string' || !userId || (expected && expected !== userId) || !valid(data))
    throw Error('invalid session');
  if (joined !== undefined && (typeof joined?.worldId !== 'string' || !joined.worldId
    || !['gm', 'player', 'viewer'].includes(joined.role))) throw Error('invalid invite');
  const { accessToken, refreshToken, accessExpires } = data;
  return { entry: { userId, accessToken, refreshToken, accessExpires }, joined };
}

export class Session {
  readonly #stop = new AbortController();
  #pending: Promise<string> | undefined;
  #writing?: Promise<void>;
  #offline = false;
  #busy = false;
  #entry: Entry | undefined;

  private constructor(readonly origin: string, private key: string, private store: Keychain, private send: Send) {}

  static async open(server: string, slot: string, store: Keychain, send: Send = fetch) {
    const url = new URL(server);
    if (!slot || url.username || url.password || url.href !== url.origin + '/'
      || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
      throw Error('invalid server or slot');
    const key = url.origin + '/' + slot;
    const session = new Session(url.origin, key, store, send);
    let entry;
    try { entry = await store.read(key); } catch { throw Error('keychain'); }
    if (entry && (!entry.userId || typeof entry.userId !== 'string' || ('accessToken' in entry && !valid(entry))))
      throw Error('keychain');
    session.#entry = entry;
    return session;
  }

  get status() {
    if (this.#stop.signal.aborted) return 'closed';
    if (this.#offline) return 'offline';
    return this.#entry?.accessToken ? 'signed-in' : 'sign-in-required';
  }

  get userId() { return this.#entry?.userId; }

  get signal() { return this.#stop.signal; }

  async close() {
    this.#stop.abort();
    // The operation that started the write reports its error. Close only waits for slot release.
    await this.#writing?.catch(() => {});
  }

  async #save(entry: Entry) {
    this.#stop.signal.throwIfAborted();
    try {
      this.#writing = this.store.write(this.key, entry);
      await this.#writing;
    } catch { throw Error('keychain'); }
    this.#stop.signal.throwIfAborted();
    this.#entry = entry;
  }

  async #http(path: string, init: RequestInit = {}) {
    this.#stop.signal.throwIfAborted();
    const url = new URL(path, this.origin);
    try {
      const response = await this.send(url.href, {
        ...init, credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)]),
      });
      this.#stop.signal.throwIfAborted();
      this.#offline = false;
      return response;
    } catch {
      this.#stop.signal.throwIfAborted();
      this.#offline = true;
      throw Error('offline');
    }
  }

  #post(action: string, body: object) {
    return this.#http('/api/auth/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  }

  login(credentials: Credentials) { return this.#signIn('login', credentials); }
  register(credentials: Credentials & { invite?: string; setupToken?: string }) { return this.#signIn('register', credentials); }

  async #signIn(action: string, credentials: Credentials) {
    if (this.#busy || this.#pending || this.#entry?.accessToken || (action === 'register' && this.userId))
      throw Error('session in use');
    this.#busy = true;
    try {
      const { entry, joined } = await parse(await this.#post(action, credentials), this.userId);
      await this.#save(entry);
      return joined;
    } finally { this.#busy = false; }
  }

  async token(): Promise<string> {
    if (this.#busy) throw Error('session in use');
    return this.#token();
  }

  async #token(rejected?: string): Promise<string> {
    this.#stop.signal.throwIfAborted();
    if (this.#pending) return this.#pending;
    const current = this.#entry;
    if (!current?.accessToken) throw Error('sign-in-required');
    if (current.accessToken !== rejected && current.accessExpires > Date.now()) return current.accessToken;
    this.#pending = this.#rotate(current).finally(() => { this.#pending = undefined; });
    return this.#pending;
  }

  async #rotate(current: Tokens & { userId: string }) {
    const probe = await this.#http('/api/server');
    if (!probe.ok || typeof (await probe.json().catch(() => null))?.openSignup !== 'boolean') {
      this.#offline = true;
      throw Error('offline');
    }
    // A replay after the server's grace period revokes every window.
    await this.#save({ userId: current.userId });
    try {
      const response = await this.#post('refresh', { refreshToken: current.refreshToken });
      const { entry } = await parse(response, current.userId);
      if (entry.refreshToken === current.refreshToken) throw Error('invalid rotation');
      await this.#save(entry);
      return entry.accessToken;
    } catch {
      this.#offline = false;
      throw Error('sign-in-required');
    }
  }

  async request(path: string, init: { method?: string; body?: string | Uint8Array<ArrayBuffer>; headers?: HeadersInit } = {}) {
    if (this.#busy) throw Error('session in use');
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin || !url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/auth/'))
      throw Error('invalid API path');
    return this.#request(url.href, init);
  }

  async #request(path: string, init: RequestInit) {
    const attempt = (token: string) => {
      const headers = new Headers(init.headers);
      headers.set('authorization', 'Bearer ' + token);
      return this.#http(path, { ...init, headers });
    };
    const token = await this.#token();
    const response = await attempt(token);
    if (response.status !== 401) return response;
    if (this.#busy && path !== '/api/auth/logout') return response;
    void response.body?.cancel().catch(() => {});
    return attempt(await this.#token(token));
  }

  async signOutEverywhere() {
    if (this.#busy) throw Error('session in use');
    this.#busy = true;
    try {
      const response = await this.#request('/api/auth/logout', { method: 'POST' });
      if (response.status !== 204) throw Error('HTTP ' + response.status);
      const marker = { userId: this.userId! };
      this.#entry = marker;
      await this.#save(marker);
    } finally { this.#busy = false; }
  }
}

export * from './sync.js';
