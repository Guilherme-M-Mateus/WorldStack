import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as Y from 'yjs';
import type { Session } from './index.js';

export class Rejected extends Error {}
export class Denied extends Error {}

/** A window has one Session per server. Multiple worlds share its socket. */
const sockets = new WeakMap<Session, HocuspocusProviderWebsocket>();
function socket(session: Session) {
  session.signal.throwIfAborted();
  let ws = sockets.get(session);
  if (!ws) {
    ws = new HocuspocusProviderWebsocket({ url: session.origin.replace(/^http/, 'ws') + '/sync' });
    sockets.set(session, ws);
    session.signal.addEventListener('abort', () => sockets.get(session)?.destroy(), { once: true });
  }
  return ws;
}

export class Channel {
  #provider: HocuspocusProvider;
  #error?: Error;
  #closed = false;

  constructor(session: Session, name: string, failed: (error: Error) => void, readonly doc = new Y.Doc(), disconnected?: () => void) {
    const fail = (error: Error) => {
      if (this.#closed) return;
      this.#error = error;
      this.close();
      failed(error);
    };
    this.#provider = new HocuspocusProvider({
      name, document: this.doc, websocketProvider: socket(session), awareness: null,
      sessionAwareness: true, token: () => session.token(),
      onDisconnect: () => disconnected?.(),
      onAuthenticationFailed: () => fail(new Denied(name)),
      onStateless: ({ payload }) => {
        let data;
        try { data = JSON.parse(payload); } catch { return; }
        if (data?.type === 'rejected') fail(new Rejected(String(data.reason)));
      },
    });
  }

  attach() { this.#provider.attach(); }
  // Read-only providers may receive a negative write acknowledgement after a downgrade.
  pending(writable: boolean) { return !this.#provider.synced || (writable && this.#provider.hasUnsyncedChanges); }

  async ready(writable = true) {
    const deadline = Date.now() + 20000;
    while (!this.#closed && this.pending(writable)) {
      if (Date.now() > deadline) throw Error('Sync timed out');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (this.#closed) throw this.#error ?? Error('Sync stopped');
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#provider.destroy();
    this.doc.destroy();
  }
}
