# Argus performance benchmarks

The suite uses the existing Express API and the production scheduler, publisher, monitoring processor, BullMQ queues, and PostgreSQL schema. The monitor processor replaces only outbound HTTP execution with a timed synthetic result. The suite runs with mail disabled. k6 connects to a run-specific loopback listener and verifies a nonce before submitting load. The dashboard workload uses the overview endpoint, which includes recent incidents.

## Historical measurements

The benchmarks ran on a Windows host with an Intel Core i3-1215U, eight logical CPUs and 15.7 GiB of RAM. Docker had eight logical CPUs and 7.61 GiB of RAM. The load generator shared the host with the services. Monitoring used one worker at concurrency 20 with synthetic responses centered on 75 ms and 3% failures.

- The 25-second mixed HTTP run at a 200 requests/s target with 144,000 historical checks and eight API pool connections recorded 200.04 successes/s, 86.23 ms API P95 and zero drops. The five-connection run recorded 191.96 successes/s, 1,450.53 ms P95 and 202 drops.
- The 65-second combined run with 1,000 monitors, 1.44 million historical checks and 50 mixed requests/s persisted all 1,083 due slots. API P95 was 130.30 ms and check start P95 was 1,529.30 ms.
- With a 250 ms scheduler poll, 5,000 monitors achieved 83.37 completions/s and 874 ms start P95. At 10,000 monitors all 10,833 slots eventually persisted, but 7,648.40 ms start P95 missed the target. The backlog peaked at 985 and took 8.94 seconds to drain.

These results describe the earlier synthetic workloads. The production Compose defaults use four API connections, concurrency five and a one-second scheduler poll. Measure the intended host, real endpoint latencies and queue age before setting capacity. The final integration audit ran the five harness tests only.

## Set up the isolated services

Use Node 22+, pnpm, Docker Compose, and a local k6 executable. See [Grafana's k6 installation guide](https://grafana.com/docs/k6/latest/set-up/install-k6/). Put k6 on PATH, pass `--k6 <absolute executable>`, or place it below the ignored `benchmarks/.local/bin` directory. The runner disables k6 usage reporting and never runs a cloud workload.

Run these commands from the repository root in Windows PowerShell.

```powershell
if (!(Test-Path benchmarks/.env.benchmark)) { Copy-Item benchmarks/.env.benchmark.example benchmarks/.env.benchmark }
docker compose --env-file benchmarks/.env.benchmark -f benchmarks/compose.yml up -d --wait
pnpm.cmd -r run build
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs http --rate 10 --mix read --seconds 30 --warmup 5 --docker-stats
```

Run these commands from the repository root on Linux.

```bash
test -f benchmarks/.env.benchmark || cp benchmarks/.env.benchmark.example benchmarks/.env.benchmark
docker compose --env-file benchmarks/.env.benchmark -f benchmarks/compose.yml up -d --wait
pnpm -r run build
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs http --rate 10 --mix read --seconds 30 --warmup 5 --docker-stats
```

The sample passwords are disposable local credentials. The harness constructs its own loopback connections and validates the dedicated PostgreSQL database, instance marker, and Redis server identity before seeding or cleanup. The ports are separate from development and integration testing. Runs take a database advisory lock and own a uniquely named schema and Redis prefix. Never point the benchmark ports at another service. Keep mail disabled and use the dedicated Compose project.

## Run a campaign

Every run seeds a fresh schema. HTTP defaults to 100 monitors distributed across ten read users and 24 hours of history at one-minute intervals. The write-heavy mix alternates create and update, using paused monitors and 19 reserved create slots per writer so no owner exceeds the current 20-monitor limit. The mixed workload performs six reads and two writes per eight arrivals. Dashboard responses include recent incidents. k6 sends one request per iteration and excludes warm-up from the steady measurements.

```text
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs http --rate 25 --mix write --seconds 30
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs http --rate 50 --mix mixed --seconds 30 --allow-high-load
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs pipeline --monitors 100 --concurrency 5 --seconds 65 --docker-stats
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs pipeline --monitors 500 --concurrency 20 --pattern burst --seconds 20
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs combined --rate 10 --mix read --monitors 100 --seconds 600 --warmup 10 --docker-stats
```

HTTP rates are 10, 25, 50, 100, and 200 requests/s. Pipeline sizes are 100, 500, 1,000, 5,000, and 10,000 monitors. Compare worker concurrency values of 5, 10, 20, 50, and 100 at a fixed load and response profile. Rates of 50 and above, counts of 1,000 and above, concurrency of 50 and above, multiple worker instances, and historical fixtures above 1.5 million rows require `--allow-high-load`. Start with the smallest values and advance only when the previous report shows stable backlog, successful drainage, and resource headroom. Use at least 60 seconds of steady observation to measure a whole interval and use `--pattern burst` separately for synchronized arrivals. A burst defaults to zero warm-up so its first cohort is measured.

Use these flags to tune workload and safety limits.

| Flag | Default and effect |
|---|---|
| `--seconds`, `--warmup`, `--drain` | 65 seconds steady, 10 seconds warm-up, and up to 45 seconds to drain |
| `--synthetic-ms`, `--failure-percent` | 75 ms center with bounded deterministic variation, and 3% synthetic HTTP failures |
| `--workers`, `--pool-max` | One BullMQ worker instance, and five connections per service pool |
| `--scheduler-batch`, `--scheduler-poll-ms` | 100 per scheduler transaction and one second between ticks |
| `--outbox-batch`, `--outbox-poll-ms` | 10 per publisher claim, and 500 ms idle polling |
| `--history-hours` | 24 hours of one-minute history in HTTP/combined runs |
| `--api-p95-ms`, `--max-error-percent`, `--max-dropped` | Under 500 ms P95, under 1% unexpected errors, zero steady drops |
| `--max-start-p95-ms`, `--max-backlog` | Under 5,000 ms steady monitoring start delay. Stop intake when a sample exceeds 5,000 due/waiting/delayed/unpublished checks |
| `--sample-ms`, `--docker-stats` | Five seconds between observations by default. Optionally record PostgreSQL and Redis container CPU/RAM, which adds time to each observation |

The runner exits with status 2 when a target is missed or a measured run stops early, and writes a report when measurements are available. It stops when sampled host available RAM drops below 512 MiB, the backlog exceeds its limit, or a sample gap exceeds 30 seconds. Runs of at least five minutes also stop after 30 seconds of sampled host CPU at 95% or more. Compare runs with matching history and workload mix. Keep the host awake during long runs. The report records unaccounted arrivals separately from k6 drops. A rate-limited request is separate from unexpected errors and from successful throughput. Pipeline expected slots come from the original schedule. Wall-clock completion rates and scheduled cohorts including drain are reported separately. The drain finishes emitted work, while monitors becoming due after scheduling stops stay parked. Scheduler delay starts at the due slot and ends at outbox creation. Queue wait ends when the processor takes the BullMQ job. End-to-end persistence is measured at the worker's post-commit return, as the check schema has no separate commit timestamp. Locally simulated endpoint failures remain valid check results.

## Storage sizing and contention measurements

The harness records PostgreSQL checkout time, connection hold time, client query time, transaction duration, active and idle connections, sampled lock waits, and WAL generated. Checkout time includes opening a fresh connection. Timing histograms use 0.1 ms buckets through 200 ms and 50 ms buckets above that. Optional Docker samples record PostgreSQL and Redis CPU and memory separately from the Node process.

Run an isolated storage observation after a complete standalone pipeline run. The storage fixture measures table, index and TOAST allocation for checks, aggregate rows, outbox, notifications and incidents. Providing the run ID adds a WAL generation estimate based on all committed checks in that run.

```text
node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs storage --monitors 100 --history-hours 24 --wal-run <run-id>
```

Use the storage report to distinguish 30-day database write volume, WAL generated, Redis memory and the log and free-space planning assumptions. Estimate resident raw-check storage using the configured raw retention window, which defaults to seven days. [Retention operations](../docs/retention-operations.md) The script builds and removes its own marked schema.

## Results and cleanup

The ignored `benchmarks/results/<run-id>` directory contains a Markdown summary, JSON metrics, NDJSON samples and k6 events, and captured PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` plans. PostgreSQL counters are deltas from the dedicated database. Results include host and harness CPU/RSS, pool connection waits, a database probe, Redis memory, queue depth, database size, and, when enabled, Docker CPU/RAM. Harness CPU/RAM combine API, publisher, scheduler, and worker instances in one Node process. k6 and Docker are separate processes on the same host. Export the report and raw metrics if you want to archive a run outside the repository.

Generate a comparison for selected runs with this command.

```text
node benchmarks/compare.mjs <run-id> <run-id>
```

Completed runs clean up their own rows and keys by default. To inspect data, use `--keep-data` or run `seed --monitors 500 --history-hours 24`, which leaves a named fixture without running a load generator. Remove retained or interrupted fixtures with `node --env-file=benchmarks/.env.benchmark benchmarks/run.mjs cleanup <run-id>`. That command checks the same instance guards and ownership marker before dropping only that schema and deleting only keys with the matching prefix. Tokens use an ephemeral signing key and the k6 fixture file is removed after each run. All temporary credentials, tooling, and generated results are ignored by Git.

Stop the benchmark services with `docker compose --env-file benchmarks/.env.benchmark -f benchmarks/compose.yml down`. The dedicated PostgreSQL volume persists between starts. Results are local synthetic measurements and are unsuitable as production SLA commitments.

See Grafana's [constant arrival rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/) and [dropped iterations](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/) documentation for interpreting load-generator limits.
