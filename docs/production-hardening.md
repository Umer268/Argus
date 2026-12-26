# Argus production setup

Set `NODE_ENV=production` on each deployed service and run `pnpm db:migrate` from a separate migration job before starting the application. Use a migration database role for schema changes and give runtime roles only the permissions their services require. Inject secrets through the deployment platform and scope Redis credentials to the Argus keyspace and commands. Keep PostgreSQL and Redis on private networks and use TLS when connections leave a trusted host or private transport.

The scheduler runs retention maintenance at startup and daily at midnight UTC. Size its maintenance budget for the check volume before switching installations with a raw-check backlog to the seven-day default. [Retention operations](retention-operations.md)

## Nginx and API settings

The API binds to loopback by default in production. Set `API_HOST` to the private bind address if Nginx runs in another container. Keep the API port inaccessible from public networks and set `TRUST_PROXY_CIDRS` to the immediate Nginx addresses. Leave this setting blank when no trusted proxy is present. Terminate HTTPS at Nginx and overwrite forwarded headers. Keep the frontend and API same-site with `FRONTEND_ORIGIN` set to the exact HTTPS frontend origin.

An upstream location for Nginx on the same host can use the following settings. Set `TRUST_PROXY_CIDRS=127.0.0.1/32` for this topology.

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 100k;
    proxy_connect_timeout 5s;
    proxy_read_timeout 20s;
}
```

Use `/health/live` for liveness and `/health/ready` for readiness. Keep Argus Redis persistent with `noeviction` so queues and email quotas survive restarts. Remove an instance from upstream traffic when readiness returns 503. Allow a termination grace period of at least 90 seconds with the largest supported provider timeout. Nginx access logs should omit query strings, authorization headers, cookies, and bodies.

## Email and quotas

Delivery defaults to disabled. Test mode delivers only to `RESEND_TEST_RECIPIENT`. For production, first verify the sending domain in Resend and configure `EMAIL_FROM` and a sending-only `RESEND_API_KEY`. Configure an independent `EMAIL_OTP_SECRET` on the API. These settings enable signup and reset OTPs, password-change confirmations, and eligible incident emails.

Authentication OTP requests share `EMAIL_OTP_GLOBAL_DAILY_LIMIT`. Allow capacity for a confirmation email after each reset. The production notification worker defaults to one job per second and keeps a separate Redis budget of 20 incident send attempts per rolling day and 600 per rolling 30 days. Retries consume that budget. Reaching the local cap stops provider calls for the affected notification and records a terminal outcome. Provider quota exhaustion also ends its retry cycle. Set both local caps below the provider allowance and leave room for authentication volume.

Resend enforces request and sending limits at the team level. Use a separate Resend team with its own quota and sending-only key for incident delivery when authentication needs independent provider capacity. Separate keys on one team still share its provider limits. [Resend Email API](https://resend.com/features/email-api)

## Service secrets

| Service | Required infrastructure credentials | Other credentials |
|---|---|---|
| API | PostgreSQL and Redis | JWT signing key, OTP key and authentication email key when enabled, Google client ID if used |
| Scheduler and retention | PostgreSQL | |
| Monitor worker and outbox publisher | PostgreSQL and Redis | |
| Notification worker | PostgreSQL and Redis when delivery is enabled | Incident email key when enabled |
| Migration job | PostgreSQL migration role | |

`DB_POOL_MAX` applies per process. Size it against the aggregate connection ceiling across all replicas. Use an egress policy around the monitor worker to block internal and metadata networks at the network layer as well as in application validation. Keep outbound monitor access limited to public HTTP and HTTPS. Set `LOG_LEVEL` to `info` or the required Winston severity.

## Review scope and remaining production checks

The monitor executor retained its public IPv4 and IPv6 policy, DNS pinning, default-port-only HTTP and HTTPS, redirect policy, certificate verification, and request deadline and size limits. Network egress restrictions provide a second enforcement layer in deployments that deliberately route public address ranges to private systems.

Authentication regressions covered credential verification, access-token version checks, refresh rotation and reuse handling, password-reset revocation, Google proof and nonce checks, OTP limits, and cross-user authorization. Existing queue retry and retention tests exercised PostgreSQL and Redis directly. The shutdown smoke test dispatched the signal handlers of all five built services on Windows using disposable PostgreSQL and Redis scopes. Verify actual signal delivery and termination grace in the production supervisor during staging.

## Modified files

```text
.dockerignore
apps/api/package.json
apps/api/src/app.ts
apps/api/src/config/env.ts
apps/api/src/index.ts
apps/api/src/middleware/error.middleware.ts
apps/api/src/middleware/request-log.middleware.ts
apps/api/src/modules/auth/auth.controller.ts
apps/api/src/modules/auth/auth.routes.ts
apps/api/src/modules/auth/email-verification/email-verification.repository.ts
apps/api/src/modules/auth/email-verification/email-verification.service.ts
apps/api/src/modules/auth/password-reset.service.ts
apps/api/src/modules/health/health.routes.ts
apps/api/src/modules/monitor/monitor.controller.ts
apps/api/src/modules/monitor/monitor.routes.ts
apps/api/src/modules/monitor/monitor.service.ts
apps/api/tests/integration/api-security.integration.test.ts
apps/api/tests/integration/monitor.integration.test.ts
apps/api/tests/integration/outbox-publisher.integration.test.ts
apps/api/tests/integration/production-email.integration.test.ts
apps/api/tests/integration/setup.ts
apps/api/tests/unit/email-verification.env.test.ts
apps/api/tests/unit/health.test.ts
apps/api/tests/unit/logger-security.test.ts
apps/monitor-worker/src/config/env.ts
apps/monitor-worker/src/index.ts
apps/monitor-worker/tests/destination-policy.test.ts
apps/notification-worker/src/config/env.ts
apps/notification-worker/src/incident-email-budget.ts
apps/notification-worker/src/index.ts
apps/notification-worker/src/notification.service.ts
apps/notification-worker/tests/env.test.ts
apps/notification-worker/tests/integration/notification.integration.test.ts
apps/outbox-publisher/src/config/env.ts
apps/outbox-publisher/src/index.ts
apps/outbox-publisher/src/publisher.service.ts
apps/scheduler/src/config/env.ts
apps/scheduler/src/index.ts
docs/production-hardening.md
env.example
packages/database/src/index.ts
packages/database/src/pool.ts
packages/database/src/repositories/monitor.repository.ts
packages/database/src/repositories/notification.repository.ts
packages/email/src/email.config.ts
packages/email/src/email.types.ts
packages/email/src/index.ts
packages/email/src/resend.provider.ts
packages/email/tests/resend.provider.test.ts
packages/logger/src/index.ts
pnpm-lock.yaml
```
