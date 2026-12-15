# Self-host WorldStack

Point a domain at the Docker host and allow incoming TCP on ports 80 and 443. Use Docker Compose v2 with Linux containers. From the repository root, replace the example domain and create a private `.env` once. If you already have one, add the two variables to it instead.

```sh
(umask 077; set -C; printf 'PUBLIC_URL=https://world.example.org\nADMIN_SETUP_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env)
docker compose up -d --build
```

Caddy obtains the certificate automatically. Once DNS and TLS are ready, check `https://world.example.org/api/server`. A new instance returns `{"openSignup":false}`. Only Caddy publishes ports. It allows 30 login and registration requests combined per minute per connecting IP. Deploy it directly at the edge because clients behind another proxy share its limit.

## Create the first admin

Run this from the same directory with Python 3. It reads the generated file, prompts privately and discards the session response. Choose a username of 3–32 letters, digits, dots, underscores or hyphens and a password of 10–1024 characters.

```sh
python3 - <<'PY'
import getpass, json, pathlib, urllib.request
env = dict(line.split('=', 1) for line in pathlib.Path('.env').read_text().splitlines() if '=' in line)
origin = env['PUBLIC_URL'].rstrip('/')
if not origin.startswith('https://'):
    raise SystemExit('Use HTTPS for registration')
body = dict(username=getpass.getpass('Username: '), password=getpass.getpass('Password: '),
            setupToken=env['ADMIN_SETUP_TOKEN'])
request = urllib.request.Request(origin + '/api/auth/register', json.dumps(body).encode(),
                                 {'Content-Type': 'application/json'})
with urllib.request.urlopen(request, timeout=30) as response:
    print('Admin created' if json.load(response)['user']['isAdmin'] else 'Account created')
PY
```

The client equivalent is `session.register({ username, password, setupToken })`. Once an account exists the setup token grants no rights. Later registrations use invitations or open signup. Keep the token configured across restarts. Protect the file and Docker access, since container inspection can reveal environment variables.

## Storage and upgrades

Run one server per data volume. The `data` volume holds SQLite databases, assets and world documents. Caddy stores certificates in `certificates`. The `backups` volume is staging space only. To take a consistent offline backup, stop writes and archive the complete data directory.

```sh
docker compose stop server
docker compose run --rm --no-deps server tar -czf /backups/worldstack-$(date -u +%Y%m%dT%H%M%SZ).tgz -C /data .
docker compose start server
docker compose cp server:/backups ./worldstack-backups
```

Store backups privately off-host. Restore into an empty data volume with the server stopped. After updating the checkout, run `docker compose up -d --build` to apply migrations. Avoid `docker compose down -v` on deployments because it deletes the volumes.

## Local build and verification

With Node 24+ and the pinned pnpm version, run `pnpm install --frozen-lockfile`, then `pnpm --filter @worldstack/server build` and `pnpm --filter @worldstack/server start`. Export the variables first. The standalone process reads `PUBLIC_URL` (canonical HTTP or HTTPS origin), `ADMIN_SETUP_TOKEN` (at least 32 characters), `DATA_DIR` (default `./data`) and `PORT` (default 3000). It listens on all interfaces over plain HTTP. Keep it private behind the proxy. The image uses `/data`.

Run `sh apps/server/test/smoke.sh` with Compose 2.24.4+ and OpenSSL. It creates a disposable project on a random loopback port, trusts only that project's local CA for the test, and exercises registration, secure sync, a 16 MiB asset, container replacement and rate limiting. It removes its own volumes on exit.
