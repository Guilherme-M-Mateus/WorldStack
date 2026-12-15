import { expect, it } from 'vitest';
import { PASSWORD, startServer } from '../../../apps/server/test/sync-harness.js';
import { ACCESS_TTL_MS } from '../../../apps/server/src/auth.js';
import { Session, type Entry } from '../src/index.js';

it('isolates two windows through lost rotation, restart, invitation and global logout', async () => {
  let now = Date.now();
  const server = await startServer({ now: () => now });
  try {
    const origin = new URL(server.syncUrl.replace('ws:', 'http:')).origin;
    const entries = new Map<string, Entry>();
    const store = {
      read: async (key: string) => entries.get(key),
      write: async (key: string, value: Entry) => { entries.set(key, value); },
    };
    const credentials = { username: 'owner', password: PASSWORD };
    let rotations = 0;
    const open = () => Session.open(origin, 'first', store, async (url, init) => {
      const response = await fetch(url, init);
      if (url.endsWith('/refresh')) {
        expect(response.status).toBe(200);
        rotations++;
        throw Error('lost response');
      }
      return response;
    });
    const first = await open(), second = await Session.open(origin, 'second', store);
    await first.register({ ...credentials, setupToken: 'test-setup' });
    await second.login(credentials);
    expect(entries.size).toBe(2);
    expect(await first.token()).not.toBe(await second.token());
    now += ACCESS_TTL_MS + 1;
    await expect(first.request('/api/me')).rejects.toThrow('sign-in-required');
    await first.close();
    expect((await second.request('/api/me')).status).toBe(200);
    now += 31000;
    const resumed = await open();
    await expect(resumed.token()).rejects.toThrow('sign-in-required');
    expect(rotations).toBe(1);
    expect((await second.request('/api/me')).status).toBe(200);

    const worldId = '01a27457-f324-753e-acab-59317b345dd6';
    const post = (path: string, data: object) => second.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    expect((await post('/api/worlds', { id: worldId, name: 'Ashfall' })).status).toBe(201);
    const { token } = await (await post('/api/worlds/' + worldId + '/invites', { role: 'player' })).json();
    const guest = await Session.open(origin, 'guest', store);
    const player = { username: 'player', password: PASSWORD };
    expect(await guest.register({ ...player, invite: token })).toEqual({ worldId, role: 'player' });
    await expect(resumed.login(player)).rejects.toThrow('invalid session');
    await resumed.login(credentials);
    await resumed.signOutEverywhere();
    expect(resumed.status).toBe('sign-in-required');
    await expect(second.request('/api/me')).rejects.toThrow('sign-in-required');
    expect((await guest.request('/api/me')).status).toBe(200);
  } finally { await server.stop(); }
});
