import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';
import { App } from '@worldstack/ui';
import type { Platform } from '@worldstack/storage';
import type { Keychain } from '@worldstack/sync-client';

declare global {
  interface Window {
    testStorage: <T>(input: { op: string; key: string; args: unknown[] }) => Promise<T>;
    testChoose: () => Promise<string | null>;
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
createRoot(document.getElementById('root')!).render(<App {...{ platform, choose, onClose, keychain, send }} />);
