#!/usr/bin/env bash
set -euo pipefail
umask 077

repo_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
env_file="${ARGUS_ENV_FILE:-$repo_dir/.env.production}"
backup_dir="${BACKUP_DIR:-$repo_dir/deploy/backups}"
retention_days="${BACKUP_RETENTION_DAYS:-14}"

if [[ ! "$retention_days" =~ ^[1-9][0-9]{0,3}$ ]]; then
  echo 'BACKUP_RETENTION_DAYS must be between 1 and 9999.' >&2
  exit 1
fi
mkdir -p -- "$backup_dir"
backup_dir="$(cd -- "$backup_dir" && pwd -P)"
project_args=()
if [[ -n "${ARGUS_COMPOSE_PROJECT:-}" ]]; then
  project_args=(-p "$ARGUS_COMPOSE_PROJECT")
fi
compose=(docker compose --env-file "$env_file" -f "$repo_dir/compose.production.yml" "${project_args[@]}")

staging="$(mktemp -d -- "$backup_dir/.argus-postgres.XXXXXXXX")"
cleanup() {
  rm -f -- "$staging/database.dump" "$staging/database.sha256"
  rmdir -- "$staging"
}
trap cleanup EXIT

"${compose[@]}" exec -T postgres sh -ec \
  'exec pg_dump --no-password --format=custom --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"' \
  > "$staging/database.dump"
# Decompress the complete archive before publishing it.
"${compose[@]}" exec -T postgres pg_restore --exit-on-error --file=/dev/null < "$staging/database.dump"
(cd -- "$staging" && sha256sum database.dump > database.sha256 && sha256sum -c database.sha256)

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup="$backup_dir/argus-postgres-$timestamp-${staging##*.}"
mv -T -- "$staging" "$backup"
trap - EXIT

# Prune only backups previously created by this script in the selected directory.
while IFS= read -r -d '' old; do
  if [[ "${old##*/}" =~ ^argus-postgres-[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9]{8}$ ]]; then
    rm -f -- "$old/database.dump" "$old/database.sha256"
    rmdir -- "$old"
  fi
done < <(find "$backup_dir" -mindepth 1 -maxdepth 1 -type d -mmin "+$((retention_days * 1440 - 1))" -print0)
printf 'Verified PostgreSQL backup saved at %s\n' "$backup"
