import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { startServer } from '../../server/test/sync-harness.js';

test('Tauri persistence, replication and role downgrade', async () => {
  test.skip(!process.env.NATIVE);
  test.setTimeout(360000);
  const server = await startServer();
  try {
    // The app and webview test share Tauri’s asset cache. Finish writing it before the second target embeds it.
    const child = spawn('cargo', ['test', '--locked', '--jobs', '1'], {
      cwd: 'src-tauri',
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, WORLDSTACK_TEST_PORT: new URL(server.syncUrl).port },
      timeout: 340000,
    });
    const status = new Promise((resolve, reject) => child.on('error', reject).on('exit', resolve));
    let changed = false;
    for await (const data of child.stdout) {
      process.stdout.write(data);
      if (!data.toString().includes('Guest ready')) continue;
      const token = (
        await server.api('POST', '/api/auth/login', {
          username: 'smoke',
          password: 'test-only-long-password',
        })
      ).json.accessToken;
      const path =
        '/api/worlds/' + (await server.api('GET', '/api/worlds', undefined, token)).json[0].id + '/members';
      const members = (await server.api('GET', path, undefined, token)).json;
      const guest = members.find((m: { username: string }) => m.username === 'guest');
      expect((await server.api('PUT', path + '/' + guest.userId, { role: 'viewer' }, token)).status).toBe(
        200,
      );
      changed = true;
    }
    expect(await status).toEqual(0);
    expect(changed).toBe(true);
  } finally {
    await server.stop();
  }
});
