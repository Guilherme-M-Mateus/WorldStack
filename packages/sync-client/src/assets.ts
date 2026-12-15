import type { WorldStore } from '@worldstack/storage';
import type { Session } from './index.js';

export async function syncAssets(session: Session, store: WorldStore, world: string,
  manager: boolean, references: Map<string, string>, signal: AbortSignal) {
  const base = '/api/worlds/' + world + '/assets';
  const local = new Map((await store.listAssets()).map(a => [a.hash, a.ext]));
  const wanted = new Set(references.keys());
  if (manager) {
    const response = await session.request(base);
    if (!response.ok) throw Error('Asset list unavailable');
    const remote = new Set<string>();
    for (const { hash } of await response.json()) {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid asset hash');
      remote.add(hash);
      wanted.add(hash);
    }
    for (const [hash, ext] of local) {
      signal.throwIfAborted();
      if (remote.has(hash)) continue;
      const body = new Uint8Array(await store.readAsset(hash));
      const result = await session.request(base + '/' + hash, {
        method: 'PUT', body, headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': ext },
      });
      if (!result.ok) throw Error('Asset upload failed: ' + result.status);
    }
  }
  const missing: string[] = [];
  for (const hash of wanted) {
    signal.throwIfAborted();
    if (local.has(hash)) continue;
    const entity = references.get(hash);
    const response = await session.request(base + '/' + hash + (entity ? '?entity=' + encodeURIComponent(entity) : ''));
    if (response.status === 404) { missing.push(hash); continue; }
    if (!response.ok || Number(response.headers.get('content-length')) > 16 * 1024 * 1024)
      throw Error('Asset download failed');
    const reader = response.body?.getReader();
    if (!reader) throw Error('Empty asset response');
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024 * 1024) {
        await reader.cancel();
        throw Error('Asset too large');
      }
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
    const bytes = await new Blob(chunks).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== hash) throw Error('Asset hash mismatch');
    signal.throwIfAborted();
    await store.putAsset(new Uint8Array(bytes), response.headers.get('x-asset-extension') ?? '');
  }
  return missing;
}
