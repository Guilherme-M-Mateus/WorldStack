import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { HocuspocusProvider } from '@hocuspocus/provider';

const write = process.argv[2] === 'write';
const host = 'localhost:' + process.env.SMOKE_PORT;
const base = 'https://' + host + '/api';
const id = '01a27457-f324-753e-acab-59317b345dd6';
const credentials = { username: 'owner', password: process.env.SMOKE_PASSWORD };
const post = (path, body, headers = {}) => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});
async function until(check) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await sleep(125);
  }
  throw Error('Timed out waiting for ' + check);
}
await until(() => fetch(base + '/server').then(r => r.ok, () => false));
if (write) assert.equal((await post('/auth/register', credentials)).status, 403);
const response = write
  ? await post('/auth/register', { ...credentials, setupToken: process.env.ADMIN_SETUP_TOKEN })
  : await post('/auth/login', credentials);
assert.equal(response.status, write ? 201 : 200);
const { user, accessToken } = await response.json();
assert.equal(user.isAdmin, true);
const auth = { authorization: 'Bearer ' + accessToken };
const data = Buffer.alloc(16 * 1024 * 1024, 0xab);
const hash = createHash('sha256').update(data).digest('hex');
const asset = base + '/worlds/' + id + '/assets/' + hash;
if (write) {
  assert.equal((await post('/worlds', { id, name: 'Smoke' }, auth)).status, 201);
  assert.equal((await fetch(asset, {
    method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream', 'x-asset-extension': 'bin' }, body: data,
  })).status, 204);
} else {
  const downloaded = await fetch(asset, { headers: auth });
  assert.equal(downloaded.status, 200);
  assert.equal(createHash('sha256').update(await downloaded.bytes()).digest('hex'), hash);
}

const provider = new HocuspocusProvider({ url: 'wss://' + host + '/sync', name: id + '/journal', token: accessToken });
try {
  await until(() => provider.synced);
  const journal = provider.document.getText('t');
  if (write) {
    journal.insert(0, 'Day one');
    await until(() => !provider.hasUnsyncedChanges);
  } else {
    assert.equal(journal.toString(), 'Day one');
  }
} finally {
  provider.destroy();
}
if (!write) {
  let status;
  for (let i = 0; i <= 30 && status !== 429; i++) {
    status = (await post('/auth/login', {}, { 'x-forwarded-for': '192.0.2.' + i })).status;
  }
  assert.equal(status, 429);
}
console.log('Smoke passed', process.argv[2]);
