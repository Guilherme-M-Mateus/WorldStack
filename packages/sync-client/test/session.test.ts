import { expect, it, vi } from 'vitest';
import { Session, type Entry } from '../src/index.js';

const user = { id: crypto.randomUUID(), username: 'alice', isAdmin: false };
const pair = (letter: string) => ({
  user, accessToken: letter.repeat(43), refreshToken: letter.toUpperCase().repeat(43), accessExpires: Date.now() + 60000,
});
const old = pair('a'), fresh = pair('b');
const credentials = { username: 'alice', password: 'a password' };

function fixture(expired = true) {
  let saved: Entry = { userId: user.id, ...old, accessExpires: expired ? 1 : old.accessExpires };
  const slot = {
    read: async () => saved,
    write: vi.fn(async (_key: string, value: Entry) => { saved = value; }),
  };
  const rotate = vi.fn(async () => Response.json(fresh));
  const probe = vi.fn(async () => Response.json({ openSignup: false }));
  const api = vi.fn(async (_token: string) => new Response());
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    if (url.endsWith('/server')) return probe();
    if (url.endsWith('/auth/refresh')) {
      expect(saved).toEqual({ userId: user.id });
      return rotate();
    }
    if (url.endsWith('/auth/login')) return Response.json(fresh);
    return api(new Headers(init.headers).get('authorization')!);
  });
  const open = () => Session.open('https://example.org', 'window-1', slot, send);
  return { open, slot, rotate, probe, api, send, saved: () => saved };
}

it('shares a refresh across HTTP and provider callers and persists before returning', async () => {
  const f = fixture(), s = await f.open();
  const [a, b] = await Promise.all([s.token(), s.token(), s.request('/api/me')]);
  expect(a).toBe(fresh.accessToken);
  expect(b).toBe(a);
  expect(f.api).toHaveBeenCalledWith('Bearer ' + a);
  expect(f.rotate).toHaveBeenCalledTimes(1);
  expect(f.saved()).toMatchObject({ refreshToken: fresh.refreshToken });
  expect(f.slot.write.mock.calls[0]![0]).toContain('https://example.org');
});

it('leaves the keychain intact offline and retries on recovery', async () => {
  const f = fixture(), s = await f.open();
  f.probe.mockRejectedValueOnce(Error(old.refreshToken));
  await expect(s.token()).rejects.toThrow(/^offline$/);
  expect(s.status).toBe('offline');
  expect(f.slot.write).not.toHaveBeenCalled();
  expect(await s.token()).toBe(fresh.accessToken);
  expect(s.status).toBe('signed-in');
});

it('does not send if the marker cannot be saved', async () => {
  const f = fixture(), s = await f.open();
  f.slot.write.mockRejectedValueOnce(Error(old.refreshToken));
  await expect(s.token()).rejects.toThrow(/^keychain$/);
  expect(f.rotate).not.toHaveBeenCalled();
  expect(f.saved()).toMatchObject({ refreshToken: old.refreshToken });
});

it.each(['lost', 'wrong account', 'malformed', 'replacement write'])('requires login after %s', async mode => {
  const f = fixture(), s = await f.open();
  f.rotate.mockImplementationOnce(async () => {
    if (mode === 'lost') throw Error(old.refreshToken);
    if (mode === 'replacement write') f.slot.write.mockRejectedValueOnce(Error(old.refreshToken));
    if (mode === 'wrong account') return Response.json({ ...fresh, user: { ...user, id: crypto.randomUUID() } });
    return Response.json(mode === 'malformed' ? {} : fresh);
  });
  await expect(s.token()).rejects.toThrow(/^sign-in-required$/);
  expect(s.status).toBe('sign-in-required');
  await s.close();
  const resumed = await f.open();
  await expect(resumed.token()).rejects.toThrow('sign-in-required');
  expect(f.rotate).toHaveBeenCalledTimes(1);
  await resumed.login(credentials);
  expect(await resumed.token()).toBe(fresh.accessToken);
});

it('reuses the replacement on a delayed 401 and never retries twice', async () => {
  const f = fixture(false), s = await f.open();
  const late = Promise.withResolvers<Response>();
  f.api.mockImplementationOnce(() => late.promise).mockImplementation(async () => new Response(null, { status: 401 }));
  const pending = s.request('/api/me');
  await vi.waitFor(() => expect(f.api).toHaveBeenCalledOnce());
  expect((await s.request('/api/me')).status).toBe(401);
  late.resolve(new Response(null, { status: 401 }));
  expect((await pending).status).toBe(401);
  expect(f.api).toHaveBeenCalledTimes(4);
  expect(f.rotate).toHaveBeenCalledOnce();
});

it('rejects foreign URLs and passes through 403 without rotating', async () => {
  const f = fixture(false), s = await f.open();
  await expect(s.request('//other.example/api/me')).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
  f.api.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await s.request('/api/me')).status).toBe(403);
  expect(f.rotate).not.toHaveBeenCalled();
});

it('ignores a late refresh after close and re-login', async () => {
  const f = fixture(), s = await f.open();
  const late = Promise.withResolvers<Response>();
  f.rotate.mockReturnValueOnce(late.promise);
  const pending = s.token();
  await vi.waitFor(() => expect(f.rotate).toHaveBeenCalledOnce());
  await s.close();
  const next = await f.open();
  await next.login(credentials);
  late.resolve(Response.json(pair('c')));
  await expect(pending).rejects.toThrow();
  expect(f.saved()).toMatchObject({ refreshToken: fresh.refreshToken });
});

it('stops before dispatch when closed during the marker write', async () => {
  const f = fixture(), s = await f.open();
  const gate = Promise.withResolvers<void>();
  const write = f.slot.write.getMockImplementation()!;
  f.slot.write.mockImplementationOnce(async (key, value) => {
    await gate.promise;
    await write(key, value);
  });
  const result = expect(s.token()).rejects.toThrow();
  await vi.waitFor(() => expect(f.slot.write).toHaveBeenCalledOnce());
  const closing = s.close();
  gate.resolve();
  await Promise.all([closing, result]);
  expect(f.rotate).not.toHaveBeenCalled();
  expect((await f.open()).status).toBe('sign-in-required');
});

it('blocks concurrent rotation during logout and requires server confirmation', async () => {
  const f = fixture(false), s = await f.open();
  f.api.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const logout = s.signOutEverywhere();
  await expect(s.token()).rejects.toThrow('session in use');
  await expect(logout).rejects.toThrow('HTTP 503');
  expect(s.status).toBe('signed-in');
  expect(f.slot.write).not.toHaveBeenCalled();
});

it('sets redirect policy on authenticated requests and rejects non-local cleartext servers', async () => {
  const f = fixture(false), s = await f.open();
  await s.request('/api/me');
  expect(f.send.mock.calls[0]![1].redirect).toBe('error');
  await expect(Session.open('http://example.org', 'window', f.slot)).rejects.toThrow('invalid server');
});

it('resumes saved tokens without contacting the server', async () => {
  const f = fixture(false), s = await f.open();
  await s.close();
  expect(await (await f.open()).token()).toBe(old.accessToken);
  expect(f.send).not.toHaveBeenCalled();
});
