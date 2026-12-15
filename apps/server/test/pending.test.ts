import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { leavesPending } from '../src/pending.js';

/** A server doc with some history, and a client that has synced it. */
function setup() {
  const server = new Y.Doc();
  server.getMap('m').set('a', 'server');
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  return { server, client };
}
/** What `client` writes in `edit`, as one update. */
function diff(client: Y.Doc, edit: () => void): Uint8Array {
  const sv = Y.encodeStateVector(client);
  edit();
  return Y.encodeStateAsUpdate(client, sv);
}

describe('leavesPending', () => {
  it('passes an ordinary update, including one deleting what it writes itself, and a repeated one', () => {
    const { server, client } = setup();
    const update = diff(client, () => client.getMap('m').set('b', 1));
    expect(leavesPending(server, update)).toBe(false);
    Y.applyUpdate(server, update);
    expect(leavesPending(server, update)).toBe(false); // already known: nothing new, nothing pending
    const own = diff(client, () => {
      client.getText('t').insert(0, 'hello');
      client.getText('t').delete(0, 2);
    });
    expect(Y.decodeUpdate(own).ds.clients.size).toBe(1); // it does carry deletions, of its own new items
    expect(leavesPending(server, own)).toBe(false);
    expect(leavesPending(server, Y.encodeStateAsUpdate(server))).toBe(false);
  });

  it('rejects an update with a gap in a client\'s clock', () => {
    const { server, client } = setup();
    diff(client, () => client.getMap('m').set('gap', 1)); // never sent
    const after = diff(client, () => client.getMap('m').set('b', 2));
    expect(leavesPending(server, after)).toBe(true);
  });

  it('rejects deleting a range the document does not have', () => {
    const { server, client } = setup();
    const unknown = new Y.Doc();
    unknown.getText('t').insert(0, 'elsewhere'); // the server never sees these items
    Y.applyUpdate(client, Y.encodeStateAsUpdate(unknown));
    const deletion = diff(client, () => client.getText('t').delete(0, 3));
    expect(Y.decodeUpdate(deletion).structs).toHaveLength(0); // only deletions, of items the server never saw
    expect(leavesPending(server, deletion)).toBe(true);
  });
});
