# Deploy Argus to a single VPS

## Prepare Ubuntu and Docker

Use a supported Ubuntu LTS host with 2 vCPU, 4–8 GB of RAM, and a separate budget for database, WAL, Redis AOF, and backup storage. Install Docker Engine, Buildx and the Compose plugin from Docker's apt repository. Use Docker Engine 28 or later for the loopback publishing behavior used here. Membership in the Docker group grants root-equivalent access. [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)

```sh
docker version
docker compose version
git clone <your-Argus-repository-url> argus
cd argus
umask 077
cp .env.production.example .env.production
chmod 600 .env.production
```

For a fresh installation, populate the empty secrets in the new file with independent random values. Run this once before initializing the database. Store the production env file and backup keys separately. Docker administrators can inspect service environments. Avoid printing resolved Compose configuration or process environments.

```sh
node --input-type=module <<'JS'
import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
const path = ".env.production"
const template = readFileSync(path, "utf8")
const filled = template.replace(
  /^(POSTGRES_PASSWORD|MIGRATION_DB_PASSWORD|APP_DB_PASSWORD|REDIS_PASSWORD|JWT_SECRET|EMAIL_OTP_SECRET)=$/gm,
  (_, key) => key + "=" + randomBytes(32).toString(key.endsWith("_PASSWORD") ? "hex" : "base64url")
)
writeFileSync(path, filled)
JS
```

Set `FRONTEND_ORIGIN` to the exact public HTTPS origin, such as `https://app.example.com`, without a path. Use the same hostname for the SPA and API. The notification worker uses this origin for incident links. Set the DNS records and provision a certificate for that hostname before exposing the service.

For Google sign-in, create a Web application OAuth client and register the exact public origin under Authorized JavaScript origins. For development, register `http://localhost` and `http://localhost:5173` on a development client. Set `GOOGLE_CLIENT_ID` to the public client ID. Compose passes it to the API and builds the same ID into the web bundle as `VITE_GOOGLE_CLIENT_ID`. Leave it blank to disable Google sign-in. The browser sends an ID token to the API, so this flow needs no client secret in the frontend. [Google Identity Services setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)

Only the public client ID and `VITE_DASHBOARD_REFRESH_SECONDS` are frontend build arguments. The dashboard polls every 30 seconds by default. Set the interval to zero to disable dashboard polling. Rebuild and recreate Nginx after changing either value. Recreate the API when changing the Google client ID. Keep private values out of all Vite variables.

Keep both email modes disabled until the sending domain is verified. For signup and password recovery set `AUTH_EMAIL_DELIVERY_MODE=production`, `AUTH_EMAIL_FROM` and a sending-only `AUTH_RESEND_API_KEY`. For incident mail set the corresponding `INCIDENT_*` values and enable the `email` profile. In test mode configure the exact normalized address in the corresponding `*_RESEND_TEST_RECIPIENT` field. Separate keys on one team share quota. Use separate teams for quota isolation. Review pending intents before enabling delivery. [Resend domains](https://resend.com/docs/dashboard/domains/introduction) · [Email budgets](production-hardening.md)

For fictional local previews, run `pnpm --filter @argus/email preview` and open `packages/email/dist/previews/index.html`. The preview generator writes HTML and plain text files locally.

Choose a private proxy subnet unused on the host. The reserved Nginx IP belongs to that subnet and sits outside Docker's automatic address allocation range. Express trusts that one IP. Nginx replaces incoming forwarding headers with the client address it observes and the scheme it terminates.

## Build and start

Run these commands from the checkout, using the same Compose project name each time. Set `ARGUS_IMAGE_TAG` to a release identifier such as the Git commit before building. The maintenance image includes both the compiled migration and retention commands.

```sh
dc() { docker compose --env-file .env.production -f compose.production.yml "$@"; }
dc config --quiet
dc --profile email build
dc up -d --wait postgres redis
dc up --no-deps --force-recreate --exit-code-from migrate migrate
dc up -d --wait
curl --fail http://127.0.0.1:8080/app/dashboard
curl --fail http://127.0.0.1:8080/health/live
curl --fail http://127.0.0.1:8080/health/ready
```

If incident delivery is configured, start the worker with `dc --profile email up -d --wait`. The proxy's local port comes from `NGINX_HOST_PORT`. The Swagger UI at `/api/v1/docs` and its `/api/v1/openapi.json` artifact default to disabled in production. Set `API_DOCS_ENABLED=true` and recreate the API container to expose them intentionally. [API guide](api-guide.md) PostgreSQL and Redis have no host port mapping, and the API listens only inside Docker networks. Regular Compose startup waits for PostgreSQL health and a successful migration job before starting application services. [Compose dependency startup order](https://docs.docker.com/compose/how-tos/startup-order/)

Nginx serves the compiled React files from `/srv/argus-web`. HTML revalidates on each visit. Hashed assets use a one-year immutable cache policy. Missing assets return 404. Requests under `/api` and `/health` go to Express. Direct visits such as `/app/settings` load the SPA and restore the session through the API. For a public deployment, verify login, refresh, logout and a protected deep link using the public HTTPS origin.

PostgreSQL initializes `argus_migrator` and `argus_app` and their schema privileges on an empty volume. The migrator owns the migrated objects. The runtime login can read and write application tables and use sequences without database administration or schema creation privileges. The bootstrap login stays with PostgreSQL for initialization and operator tasks. Initialization scripts run only for new clusters. Changing the env file alone does not rotate persisted role passwords. When adopting an existing cluster, provision equivalent roles and grants on a staging copy before moving the production connection. Preserve its existing migration history.

A failing migration holds dependent services at the startup gate. Stop the rollout and inspect `dc logs migrate postgres`. Check database connectivity, credentials, the migration lock, and pending migration SQL. Review the database backup before correcting a failed migration. The migration runner applies SQL in a transaction and takes its database lock. Do not bypass the successful-job gate or reset the database to make a migration pass.

## Observe and tune

```sh
dc --profile email ps -a
dc logs --tail 100 -f nginx api monitor-worker outbox-publisher
dc --profile email stats --no-stream
```

The default limits across eight long-running services total 1.70 CPU cores and 2,464 MiB of container memory. Each one-shot service is capped at 0.15 CPU and 192 MiB. The default connections for the five backend services total 12, plus one for the scheduler's retention pool. PostgreSQL allows 40 connections, leaving room for maintenance and operator access. A Redis maxmemory of 192 MiB in a 512 MiB container leaves room for allocator overhead, client buffers and AOF rewrites. Observe disk, RSS, queue age and PostgreSQL connection waits before raising limits. Local benchmarks describe their test host and synthetic workloads.

Start with a single monitor worker at concurrency five and one scheduler at a one-second poll and batch size 100. Adjust `MONITOR_WORKER_CONCURRENCY`, `SCHEDULER_POLL_INTERVAL_MS`, and `API_DB_POOL_MAX` in the env file and recreate the affected services with `dc up -d --wait`. Scale monitoring with `dc up -d --wait --scale monitor-worker=2` after measuring CPU, queue age and database headroom. Each replica adds one container's resource limits and its own pool. On a 2 vCPU VPS, reduce per-replica limits or increase capacity before scaling. Apply the same budgeting when raising any Compose resource control.

PostgreSQL, Redis, API and Nginx have health probes. For the scheduler, publisher and workers, check recent persisted checks, oldest pending outbox age, queue age and delivery failures. Compose checks process state for those services. Restart an affected service with `dc restart monitor-worker` or `dc --profile email restart notification-worker` and verify that work resumes. Use `up -d --wait` to apply changed settings. The local log driver rotates three 10 MiB files per container.

Size disk from measured row and index sizes and the check rate. At 60-second intervals each continuously active monitor produces 1,440 checks per day. Budget for raw checks, aggregates, outbox, growing incident and notification history, WAL, Redis AOF rewrites, images, logs and backup staging. Keep at least 30% free after those allowances. Track free space and inodes on the Docker and backup filesystems with `df -h` and `df -i`. Review `docker system df` and database growth regularly. See the [storage benchmark](../benchmarks/README.md) for workload-specific estimates.

## Retention maintenance

The scheduler runs retention at startup and at midnight UTC by default. Use the standalone maintenance profile for a preview, catch-up, or a dedicated daily timer. Defaults keep raw checks for seven days and daily statistics for 90 days. Outbox cleanup removes only aged successful publications that satisfy the raw archive fence or durable notification checks. Completed monitoring and notification jobs follow their bounded queue policies. [Retention operations](retention-operations.md)

```sh
dc --profile maintenance run --rm retention node scheduler/dist/retention.js --dry-run
dc --profile maintenance run --rm retention
```

When using a standalone timer, set `SCHEDULER_RUN_RETENTION=false` and recreate the scheduler so only the timer runs daily cleanup. Run the preview first. For systemd, use a oneshot service with the checkout as `WorkingDirectory` and this command as `ExecStart`:

```ini
ExecStart=/usr/bin/docker compose --env-file .env.production -f compose.production.yml --profile maintenance run --rm retention
```

Attach a timer with `OnCalendar=*-*-* 00:00:00 UTC` and `Persistent=true`. A UTC-configured cron host can run the same command at `0 0 * * *` after changing into the checkout. Review batch-limit warnings and size the run budget or schedule catch-up runs as needed.

## Back up and restore

```sh
BACKUP_DIR=/var/backups/argus BACKUP_RETENTION_DAYS=14 bash deploy/backup-postgres.sh
```

The script creates UTC-timestamped custom-format archives, verifies that the full archive can be decoded, writes a SHA-256 manifest, and prunes only its own expired backups. Use a private directory and retain its owner-only permissions. Set `ARGUS_ENV_FILE` or `ARGUS_COMPOSE_PROJECT` when using a non-default project. Encrypt each verified archive and its manifest before it leaves the VPS, for example by streaming a tar archive through `age` to a designated offline recovery key. Store ciphertext off-server, keep the recovery key separate, and rehearse restores from the off-server copy. A checksum checks archive integrity. Encryption and authenticated backup storage protect confidentiality and provenance. [PostgreSQL dump backups](https://www.postgresql.org/docs/16/backup-dump.html)

Test restoring from a trusted archive against a separate Compose project with a fresh PostgreSQL volume. Never use an existing production database as the restore target.

```sh
restore_dc() {
  docker compose -p argus-restore-check --env-file .env.production -f compose.production.yml "$@"
}
backup=/var/backups/argus/<verified-backup-directory>
(cd "$backup" && sha256sum -c database.sha256)
restore_dc up -d --wait postgres
test "$(restore_dc exec -T postgres sh -ec 'exec psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = current_schema()"')" = 0 &&
  restore_dc exec -T postgres sh -ec 'exec pg_restore --exit-on-error --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$backup/database.dump"
restore_dc exec -T postgres sh -ec 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM schema_migrations; SELECT count(*) FROM monitors;"'
restore_dc down
```

Run the commands only after the empty-target check succeeds. The archive preserves ownership and grants, so create the same database roles on the fresh target before restoring. Use the original archive's checksums and verify representative counts and query permissions. [PostgreSQL pg_restore](https://www.postgresql.org/docs/16/app-pgrestore.html)

Redis uses AOF with one-second fsync and `noeviction`. A crash can lose recent queue writes. A PostgreSQL backup alone cannot recover jobs already published to Redis. The outbox has typically marked those rows as published, so a lost Redis queue will not automatically republish them. For a coordinated recovery point, quiesce the API, scheduler and workers and capture the Redis AOF directory and its manifest alongside the database backup using a consistent stopped-server snapshot. After restoring mismatched snapshots, inspect pending and failed events, Redis jobs, PostgreSQL checks, and notification delivery state before replaying any work. Keep provider idempotency windows and uncertain deliveries in view. [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)

## Update, stop and roll back

1. Verify an off-server backup and record the deployed Git revision and image tag.
2. Build the new tag with `dc --profile email build`. Stage the images before the maintenance window.
3. Stop writers and background jobs with `dc --profile email stop nginx api scheduler outbox-publisher monitor-worker notification-worker`. Keep PostgreSQL and Redis available.
4. Rerun the explicit migration command and check its exit status. Restart the desired services with `dc up -d --wait` and enable the email profile if configured.
5. Recheck readiness and a representative monitoring flow.

Roll back by selecting the previous Compose revision and image tag when the database schema is compatible. For an incompatible migration, use the reviewed database recovery procedure and reconcile Redis before resuming workers. Retain the old images until verification finishes. `dc stop` preserves containers and volumes. `dc down` removes project containers and networks while keeping named volumes. **Never run `docker compose down -v`, remove the production data volumes, or prune volumes as part of an update or rollback.**

## Firewall, domain and HTTPS

Allow SSH only from approved sources. Keep the local proxy binding until Nginx is configured for TLS with the correct certificate and hostname. When enabling external access, publish only the intended TLS listener and an optional HTTP redirect or ACME challenge listener. Mount certificate material read-only and retain the API proxy paths, forwarding-header replacement, and security headers. Add HSTS only after HTTPS is working. Update the exact frontend origin and OAuth configuration at the same time, then verify secure cookies.

In a deployment-specific Nginx configuration, add the TLS listener below and mount the corresponding files read-only and readable by the Nginx user. Test the internal TLS listener before publishing host port 443 to container port 8443.

```nginx
listen 8443 ssl;
ssl_certificate /run/argus-tls/fullchain.pem;
ssl_certificate_key /run/argus-tls/privkey.pem;
ssl_protocols TLSv1.2 TLSv1.3;
```

Mount the deployment-specific configuration at `/etc/nginx/nginx.conf` with a read-only Compose override. Start from the bundled configuration and retain the static root, cache map and SPA fallback. Keep port 8080 internal for the container health check. Use a separate TLS server block for the public hostname and publish host 443 to container 8443. Test certificate renewal and reload Nginx after renewal.

Docker published ports can bypass host UFW's normal input rules. Enforce the external policy with the cloud firewall and the Docker-aware rules appropriate to the host backend. Separate outbound internet access from data-network traffic. Preserve required PostgreSQL and Redis traffic, permit trusted DNS and public monitor HTTP/HTTPS, and block monitor egress to host management, private and link-local networks and cloud metadata wherever the host routes them. Keep Google OAuth and Resend HTTPS available only to the processes that need it. The app keeps its existing SSRF and DNS-pinning rules. [Docker packet filtering and firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

## Reproduce the localhost smoke test

Use a fresh disposable project. Copy the production example to the ignored `.env.smoke` file and fill its required fields with disposable secrets. Set `POSTGRES_DB=argus_smoke`, `ARGUS_IMAGE_TAG=smoke`, `SCHEDULER_RUN_RETENTION=false`, and choose an unused `NGINX_HOST_PORT`. Use a fresh private proxy subnet if the production project already runs on the host. The smoke overlay disables internet access for the worker egress network and mounts transport mocks only into those containers.

```sh
smoke_dc() {
  docker compose --env-file .env.smoke -f compose.production.yml \
    -f deploy/smoke/compose.smoke.yml -p argus-smoke --profile email "$@"
}
smoke_dc build
smoke_dc up -d --wait
node deploy/smoke/verify.mjs
smoke_dc down
```

The smoke test creates a disposable verified user and monitor. It checks direct routes, caching, API boundaries, failed and recovered checks, dashboard and analytics, the two mocked notification outcomes, retention preview and persistence after database and Redis replacement. The loopback HTTP transport uses an explicit test Origin for login. Real browser authentication needs the configured HTTPS origin.

## Final integration verification

On Docker Desktop Linux amd64, all seven custom images built and all eight long-running services started. PostgreSQL, Redis, API and Nginx reported healthy. The four background processes completed the scheduled check and email pipeline. A fresh migration applied 17 files and a rerun found no pending changes. The smoke test passed after a polling timeout on the first attempt. The mock now tracks each monitor separately. All six application containers stopped with exit code zero.

The verified PostgreSQL archive restored into an empty, separate project. The runtime role read the same 17 migration records, one user, three monitors including a soft-deleted test monitor, ten checks and four mock deliveries. The runtime role lacked schema creation permission.

All ten workspace builds and TypeScript checks passed. The 735 automated tests comprised 291 backend and shared-package unit tests, 342 integration tests, 97 web tests and five benchmark harness tests. Chrome exercised the production bundle through a local HTTPS-origin request mapping to loopback Nginx. Signup, recovery, session refresh, monitor operations, account settings and protected navigation passed using disposable accounts and mock email. The browser checks covered 1440, 390 and 320 pixel widths. Live Google sign-in, real email delivery, external monitoring and public TLS require staging verification.

## Earlier deployment measurements

The six application images built on Docker Desktop Linux amd64. Node 22.15.0 and pnpm 12.30.1 installed and packaged from the frozen lockfile. The final API image passed a native Argon2 hash-and-verify probe as its non-root runtime user.

| Image | Docker size | Smoke memory sample |
|---|---:|---:|
| API | 383 MB | 73.70 MiB |
| Scheduler | 339 MB | 23.59 MiB |
| Outbox publisher | 375 MB | 45.15 MiB |
| Monitor worker | 375 MB | 46.09 MiB |
| Notification worker | 376 MB | 59.77 MiB |
| Maintenance | 360 MB | One-shot |
| PostgreSQL | 435 MB | 27.55 MiB |
| Redis | 58.5 MB | 5.45 MiB |
| Nginx | 93.4 MB | 2.80 MiB |

One light-load sample used about 284 MiB across the long-running containers. Container CPU ranged from 0.02% to 18.90% of one core in that sample. Images share layers, so their displayed sizes do not represent additive disk usage or transfer size.

- A fresh database applied 17 migrations. A forced migration failure kept the API unstarted in a separate project. The production topology started five backend services, PostgreSQL, Redis and Nginx in the isolated smoke project. The proxy was bound to loopback and the app and data services had no published ports.
- Password login and the API path worked through Nginx. The proxy rejected an oversized request, ignored a spoofed forwarded client address and recovered after replacing the API container.
- A scheduled check failed and then recovered. The pipeline stored both checks, opened and resolved an incident, and recorded mock acceptance of each notification. The real monitor transport and Resend were simulated only in the smoke overlay.
- PostgreSQL and Redis preserved records across recreation. The service pipeline resumed and persisted another successful check. The maintenance preview reported seven and 90 days, and the scheduler completed its automatic startup run. Nginx and all five backend containers handled normal stop signals and exited with code zero.
- The PostgreSQL backup passed archive decoding and SHA-256 verification. The isolated restore contained 17 migration records, one monitor, four check records and two accepted mock notifications. The restored runtime login could read them.
- Builds and TypeScript checks passed for all nine packages. All 615 automated tests passed, including 271 application unit tests, 339 integration tests and five benchmark harness tests.

### Changed files

- Images and configuration — `Dockerfile`, `compose.production.yml`, `.dockerignore`, `.gitignore`, `.gitattributes`, `.env.production.example` and the manifests of all five apps and four shared packages.
- Scheduling — `apps/scheduler/src/config/env.ts` and `apps/scheduler/src/index.ts`.
- Deployment assets — `deploy/nginx/nginx.conf`, `deploy/postgres/init-roles.sql`, `deploy/redis/start.sh`, and `deploy/backup-postgres.sh`.
- Smoke verification — `deploy/smoke/compose.smoke.yml`, `deploy/smoke/transport.mjs`, `deploy/smoke/seed-user.mjs`, and `deploy/smoke/verify.mjs`.
- Operations — `docs/deployment.md`.
