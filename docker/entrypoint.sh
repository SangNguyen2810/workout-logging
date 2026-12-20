#!/bin/sh
set -eu

# Migrations take an advisory lock, so several instances starting together apply them once.
node dist/database/migrate.js

if [ "${SEED_DEMO_USER:-false}" = "true" ]; then
  node dist/database/seed-demo-user.js
fi

# exec so the service is the main process and receives SIGTERM for a graceful shutdown.
exec node dist/main.js
