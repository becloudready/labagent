#!/bin/sh
# Container start: make missing secrets (bootstrap.mjs), load them into the environment, then run the server as PID 2 under tini.
set -eu
umask 077
DATA="${CONSOLE_DATA_DIR:-/data}"
node /opt/console/bootstrap.mjs
# Sign-in works with no settings at all: this address and the password in /data/keys/admin_password (./labagent-console password).
export CONSOLE_ADMIN_EMAILS="${CONSOLE_ADMIN_EMAILS:-admin@labagent.test}"
# The address in redirects and email links. On a server set PUBLIC_URL in labagent.env (https://...).
export PUBLIC_URL="${PUBLIC_URL:-http://localhost:3000}"

from_file() {     # from_file VAR FILE: set VAR from FILE unless the environment already sets it
  eval "current=\${$1:-}"
  if [ -z "$current" ] && [ -f "$2" ]; then
    value=$(cat "$2")
    export "$1=$value"
  fi
}
from_file JWT_SECRET "$DATA/keys/jwt_secret"
from_file CREDENTIALS_PRIVATE_KEY "$DATA/keys/credentials_private.pem"
from_file CREDENTIALS_PUBLIC_KEY "$DATA/keys/credentials_public.pem"
from_file CONSOLE_ADMIN_PASSWORD "$DATA/keys/admin_password"

# A finished shutdown is over: start clean. A shutdown that was cut off (request without done) carries on, so its machines still get destroyed.
if [ -f "$DATA/teardown.done" ]; then rm -f "$DATA/teardown.request" "$DATA/teardown.done"; fi
# One server per container, so a lock left by the previous run is always stale (its pid may even match a live process here).
rm -f "$DATA/worker.lock"
exec node /app/server.js
