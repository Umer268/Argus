# Argus

*A hundred eyes on your APIs.*

Argus is a self-hosted API monitoring platform that checks endpoints at regular intervals, tracks uptime and response times, and sends email alerts when a service goes down or recovers.

## Features

- Scheduled HTTP health checks with configurable intervals and failure thresholds.
- Uptime, latency, check history and incident tracking.
- Email alerts for outages and recoveries.
- Email verification, password recovery and Google sign-in.
- Automatic data retention and historical aggregation.

## Architecture

Argus is a TypeScript monorepo with independent API, scheduler, outbox publisher, monitor worker and notification worker services.

![Argus System Architecture](docs/images/architecture.png)

PostgreSQL is the source of truth. The transactional outbox keeps scheduling and notification intents durable, while bounded worker concurrency and idempotent database writes help handle retries safely.

**Stack:** TypeScript, Node.js, Express, PostgreSQL, Redis, BullMQ, React, Vite, Docker, Nginx and Resend.

## Performance

In a local synthetic load test, Argus handled 200 mixed API requests per second with an API P95 of 86.23 ms and zero dropped requests. The final local integration audit reported 735 automated tests.

These results are from a development machine, not a production SLA. See the [benchmark details](benchmarks/README.md).

## Run locally

Requires Node.js 22.15.0, pnpm 12.30.1 and Docker Compose. Copy the environment templates only on a fresh setup.

```bash
pnpm install --frozen-lockfile
cp .env.example .env
cp apps/web/.env.example apps/web/.env
```

Configure the database connection and independent JWT and OTP secrets in the root `.env`. Enable Resend test delivery for email verification and recovery; configure Google sign-in if needed.

```bash
docker compose up -d --wait
pnpm db:migrate
pnpm -r run build
```

Start each service in a separate terminal:

```bash
pnpm --filter @argus/api dev
pnpm --filter @argus/scheduler dev
pnpm --filter @argus/outbox-publisher dev
pnpm --filter @argus/monitor-worker dev
pnpm --filter @argus/notification-worker dev
pnpm --filter @argus/web dev
```

Open [http://localhost:5173](http://localhost:5173). Start the notification worker only when email delivery is configured.

## Documentation

- [API reference](docs/api-guide.md)
- [Production deployment](docs/deployment.md) — Docker Compose, Nginx, HTTPS and backups
- [Data retention](docs/retention-operations.md)
- [Benchmarks](benchmarks/README.md)

Argus is built and tested locally. Public production deployment is the next step.
