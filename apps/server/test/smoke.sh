#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
export PUBLIC_URL=https://localhost
export ADMIN_SETUP_TOKEN=$(openssl rand -hex 32)
export SMOKE_PASSWORD=$(openssl rand -hex 24)
project=worldstack-smoke-$(openssl rand -hex 6)
compose() {
  docker compose -p "$project" -f docker-compose.yml -f apps/server/test/compose.smoke.yml "$@"
}
ca=$(mktemp)
trap 'rm -f "$ca"; compose down -v --rmi local' EXIT
compose up --build -d
export NODE_EXTRA_CA_CERTS="$ca"
export SMOKE_PORT=$(compose port caddy 443 | cut -d: -f2)
for i in $(seq 1 30); do
  if compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$ca" 2>/dev/null; then break; fi
  sleep 1
done
if ! test -s "$ca"; then compose logs --tail 10; exit 1; fi
node apps/server/test/smoke.mjs write
compose stop server
compose run --rm --no-deps server tar -czf /backups/check.tgz -C /data .
compose up -d --force-recreate --no-deps server
node apps/server/test/smoke.mjs read
