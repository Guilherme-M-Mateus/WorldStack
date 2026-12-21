import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';
import { App } from '@worldstack/ui';
import type { Platform } from '@worldstack/storage';
import type { Keychain } from '@worldstack/sync-client';
import type { AiPort, FetchImage, McpPort, RulesPort } from '@worldstack/ai';

declare global {
  interface Window {
    testStorage: <T>(input: { op: string; key: string; args: unknown[] }) => Promise<T>;
    testChoose: () => Promise<string | null>;
    testAi?: AiPort;
    testRules?: { path: string; fetch: (path: string) => Promise<string> };
  }
}
const encode = (v: unknown) =>
  v instanceof Uint8Array ? [...v] : typeof v === 'bigint' ? { integer: String(v) } : v;
async function call<T>(op: string, key: string, ...args: unknown[]): Promise<T> {
  const input = { op, key, args: args.map(encode) };
  if (!isTauri()) return window.testStorage(input);
  return invoke<T>('storage', input);
}
const platform: Platform = {
  fs: {
    mkdir: (p) => call('mkdir', p),
    exists: (p) => call('exists', p),
    size: (p) => call('size', p),
    readFile: async (p) => new Uint8Array(await call<number[]>('readFile', p)),
    writeFile: (p, b) => call('writeFile', p, b),
    readdir: (p) => call('readdir', p),
    copyFile: (p, q) => call('copyFile', p, q),
    rename: (p, q) => call('rename', p, q),
    remove: (p) => call('remove', p),
  },
  async openDb(p) {
    await call('open', p);
    return {
      exec: (s) => call('exec', p, s),
      close: () => call('close', p),
      run: (s, a = []) => call('run', p, s, a.map(encode)),
      async all<T>(s: string, a = []) {
        const rows = await call<Record<string, unknown>[]>('all', p, s, a.map(encode));
        for (const row of rows)
          for (const [k, v] of Object.entries(row)) {
            if (Array.isArray(v)) row[k] = new Uint8Array(v);
            else if (v && typeof v === 'object' && 'integer' in v) row[k] = BigInt(String(v.integer));
          }
        return rows as T[];
      },
    };
  },
};
const keychain: Keychain = {
  async read(key) {
    const v = await invoke<string | null>('credential', { key });
    return v ? JSON.parse(v) : undefined;
  },
  async write(key, value) {
    await invoke('credential', { key, value: JSON.stringify(value) });
  },
};
async function send(url: string, init: RequestInit) {
  const body = init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : [];
  const res = await invoke<{ data: number[]; status: number; headers: Record<string, string> }>('http', {
    url,
    method: init.method ?? 'GET',
    headers: Object.fromEntries(new Headers(init.headers)),
    body: [...body],
  });
  init.signal?.throwIfAborted();
  if (res.status >= 300 && res.status < 400) throw Error('Server redirect refused');
  return new Response(res.status === 204 ? null : new Uint8Array(res.data), res);
}
const choose = (): Promise<string | null> => (isTauri() ? invoke('choose') : window.testChoose());
const onClose = async (close: () => Promise<void>) => {
  if (!isTauri()) return () => {};
  const win = getCurrentWindow();
  return win.onCloseRequested(async (e) => {
    e.preventDefault();
    await close();
    await win.destroy();
  });
};
const ai: AiPort | undefined = !isTauri()
  ? window.testAi
  : {
      status: () => invoke('ai_status'),
      configure: (kind, base, key) => invoke('ai_configure', { kind, base, key: key ?? null }),
      async stream(body, onChunk, signal) {
        const id = crypto.randomUUID();
        let ended!: () => void;
        const done = new Promise<void>((resolve) => (ended = resolve));
        const on = new Channel<number[]>();
        // Rust sends an empty chunk last; channel messages may arrive after the command returns.
        on.onmessage = (bytes) => (bytes.length ? onChunk(new Uint8Array(bytes)) : ended());
        const stop = () => void invoke('ai_cancel', { id });
        signal.addEventListener('abort', stop, { once: true });
        try {
          await invoke('ai_stream', { id, body, on });
          await done;
        } finally {
          signal.removeEventListener('abort', stop);
        }
        signal.throwIfAborted();
      },
    };
const mcp: McpPort | undefined = !isTauri()
  ? undefined
  : {
      async start(port, token, handle) {
        const off = await getCurrentWebviewWindow().listen('mcp', async ({ payload }: { payload: { id: number; body: string } }) => {
          let body = '';
          try {
            body = (await handle(payload.body)) ?? '';
          } catch {
            body = JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
          }
          await invoke('mcp_reply', { id: payload.id, body });
        });
        try {
          await invoke('mcp_start', { port, token });
        } catch (e) {
          off();
          throw e;
        }
        return async () => {
          off();
          await invoke('mcp_stop');
        };
      },
    };
const rules: RulesPort | undefined = isTauri()
  ? { open: () => platform.openDb('app/rules.sqlite'), fetch: (path) => invoke<string>('open5e', { path }) }
  : window.testRules && { open: () => platform.openDb(window.testRules!.path), fetch: window.testRules.fetch };
const fetchImage: FetchImage = async (url) => {
  if (/^\/bank\/[a-z0-9-]+\.(png|webp|jpg)$/.test(url)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Bundled image unavailable');
    return new Uint8Array(await response.arrayBuffer());
  }
  if (!isTauri()) throw new Error('Remote artwork requires the desktop app');
  return new Uint8Array(await invoke<ArrayBuffer>('fetch_image', { url }));
};
// Browser-only (tests): an in-memory keychain and the page's own fetch, since there is no Tauri backend.
const browserSlots = new Map<string, Parameters<Keychain['write']>[1]>();
const browserKeys: Keychain = {
  async read(k) {
    return browserSlots.get(k);
  },
  async write(k, v) {
    browserSlots.set(k, v);
  },
};
const ports = isTauri() ? { keychain, send } : { keychain: browserKeys, send: window.fetch.bind(window) };
createRoot(document.getElementById('root')!).render(<App {...{ platform, choose, onClose, ai, mcp, rules, fetchImage, ...ports }} />);
