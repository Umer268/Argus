#!/bin/sh
set -eu

case "${REDIS_PASSWORD:-}" in
  ''|*[!a-zA-Z0-9_-]*) echo 'REDIS_PASSWORD must be URL-safe' >&2; exit 1 ;;
esac
if [ "${#REDIS_PASSWORD}" -lt 32 ]; then
  echo 'REDIS_PASSWORD must have at least 32 characters' >&2
  exit 1
fi

exec docker-entrypoint.sh redis-server \
  --appendonly yes --appendfsync everysec --save "" \
  --maxmemory "$REDIS_MAXMEMORY" --maxmemory-policy noeviction \
  --requirepass "$REDIS_PASSWORD"
