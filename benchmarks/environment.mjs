import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createDatabasePool } from "../packages/database/dist/index.js";
import { poolTelemetry } from "./pool-telemetry.mjs";

const dependency = (path, name) => import(pathToFileURL(createRequire(new URL(path, import.meta.url)).resolve(name)));
const { createClient } = await dependency("../packages/queue/package.json", "redis");
const { runner } = await dependency("../packages/database/package.json", "node-pg-migrate");
const idPattern = /^argus_bench_[a-f0-9]{16}$/;

const numbers = {
  rate: [10, 1, 200], monitors: [100, 100, 10000], concurrency: [20, 1, 100], workers: [1, 1, 4],
  warmup: [10, 0, 120], seconds: [65, 5, 1800], drain: [45, 5, 180],
  "history-hours": [24, 1, 72], "pool-max": [5, 1, 50], "synthetic-ms": [75, 1, 5000],
  "failure-percent": [3, 0, 100], "max-backlog": [5000, 1, 50000],
  "api-p95-ms": [500, 1, 20000], "max-error-percent": [1, 0, 100],
  "max-start-p95-ms": [5000, 1, 120000], "max-dropped": [0, 0, 20000],
  "scheduler-batch": [100, 1, 1000], "scheduler-poll-ms": [1000, 100, 5000],
  "outbox-batch": [10, 1, 100], "outbox-poll-ms": [500, 50, 5000],
  "sample-ms": [5000, 500, 10000],
};
export function options(args = process.argv.slice(2)) {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: {
      ...Object.fromEntries(Object.keys(numbers).map((key) => [key, { type: "string" }])),
      mix: { type: "string", default: "read" }, pattern: { type: "string", default: "steady" },
      "allow-high-load": { type: "boolean" }, "keep-data": { type: "boolean" },
      "docker-stats": { type: "boolean" }, k6: { type: "string" },
      "wal-run": { type: "string" },
    },
  });
  const [mode, id, ...other] = positionals;
  if (!["http", "pipeline", "combined", "storage", "seed", "cleanup"].includes(mode) || other.length || (mode !== "cleanup" && id)) {
    throw new Error("Expected http, pipeline, combined, storage, seed, or cleanup <run-id>. See benchmarks/README.md.");
  }
  if (mode === "cleanup" && !idPattern.test(id ?? "")) throw new Error("Invalid benchmark run ID.");
  if (values["wal-run"] && (mode !== "storage" || !idPattern.test(values["wal-run"]))) {
    throw new Error("--wal-run must be a local pipeline result ID and is only available in storage mode.");
  }
  const parsed = { ...values, mode, id: id ?? "argus_bench_" + randomBytes(8).toString("hex") };
  for (const [key, [fallback, min, max]] of Object.entries(numbers)) {
    const value = values[key] === undefined ? fallback : /^\d+$/.test(values[key]) ? Number(values[key]) : NaN;
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid --${key}. Expected ${min}–${max}.`);
    parsed[key] = value;
  }
  if (parsed.pattern === "burst" && values.warmup === undefined) parsed.warmup = 0;
  if (![10, 25, 50, 100, 200].includes(parsed.rate) || ![100, 500, 1000, 5000, 10000].includes(parsed.monitors) ||
      ![5, 10, 20, 50, 100].includes(parsed.concurrency) || !["read", "write", "mixed"].includes(parsed.mix) ||
      !["steady", "burst"].includes(parsed.pattern)) throw new Error("Unsupported benchmark workload.");
  const historicalRows = parsed.mode === "pipeline" ? 0 : parsed.monitors * parsed["history-hours"] * 60;
  if (!parsed["allow-high-load"] && (parsed.rate >= 50 || parsed.monitors >= 1000 || parsed.concurrency >= 50 ||
      parsed.workers > 1 || historicalRows > 1_500_000)) {
    throw new Error("This workload requires --allow-high-load. Establish a smaller baseline first.");
  }
  return parsed;
}

function connectionSettings() {
  const { ARGUS_BENCHMARK, BENCH_POSTGRES_PASSWORD, BENCH_REDIS_PASSWORD } = process.env;
  const password = /^[a-zA-Z0-9_-]{14,128}$/;
  if (ARGUS_BENCHMARK !== "isolated-local" || !password.test(BENCH_POSTGRES_PASSWORD ?? "") ||
      !password.test(BENCH_REDIS_PASSWORD ?? "")) {
    throw new Error("An explicit benchmark environment file with disposable credentials is required.");
  }
  return {
    pgUrl: `postgresql://argus_benchmark:${BENCH_POSTGRES_PASSWORD}@127.0.0.1:55433/argus_benchmark`,
    redisUrl: `redis://:${BENCH_REDIS_PASSWORD}@127.0.0.1:56380/0`,
  };
}

export async function localInfrastructure(config) {
  if (!idPattern.test(config.id)) throw new Error("Invalid benchmark run ID.");
  const { pgUrl, redisUrl } = connectionSettings();
  const adminPool = createDatabasePool(pgUrl, { max: 1, statement_timeout: 120_000 });
  const makeRedis = (keyPrefix = "") => {
    const client = createClient({
      url: redisUrl, keyPrefix, disableOfflineQueue: true,
      socket: { connectTimeout: 3000, reconnectStrategy: false },
      commandOptions: { timeout: 3000, rejectInFlight: true },
    });
    client.on("error", () => {});
    return client;
  };
  const redis = makeRedis();
  let admin;
  try {
    admin = await adminPool.connect();
    const { rows: [scope] } = await admin.query(`SELECT current_database() AS db, current_user AS role,
      current_setting('argus.benchmark', true) AS marker`);
    if (scope.db !== "argus_benchmark" || scope.role !== "argus_benchmark" || scope.marker !== "isolated") {
      throw new Error("PostgreSQL did not identify itself as the benchmark instance.");
    }
    await redis.connect();
    const info = await redis.info("server");
    const redisConfig = await redis.configGet("databases");
    if (!/^tcp_port:6390\r?$/m.test(info) || redisConfig.databases !== "1") {
      throw new Error("Redis did not identify itself as the benchmark instance.");
    }
    const { rows: [lock] } = await admin.query("SELECT pg_try_advisory_lock(564201) AS acquired");
    if (!lock.acquired) throw new Error("Another benchmark or cleanup is active.");
  } catch (error) {
    if (redis.isOpen) redis.destroy();
    admin?.release();
    await adminPool.end();
    throw new Error(error.message?.startsWith("Another benchmark") || error.message?.includes("identify itself")
      ? error.message : "Cannot connect to the dedicated benchmark PostgreSQL and Redis services.");
  }

  const { id } = config;
  let statistics = false;
  const telemetry = poolTelemetry();
  const pool = (purpose, max = config["pool-max"]) => telemetry.track(createDatabasePool(pgUrl, {
    max, application_name: `${id}:${purpose}`, options: `-c search_path=${id},public`,
    statement_timeout: 15_000, query_timeout: 16_000,
  }), purpose);
  return {
    pgUrl, redisUrl, redis, makeRedis, pool, telemetry,
    get statistics() { return statistics; },
    async prepare() {
      try {
        await admin.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
        statistics = true;
      } catch (error) {
        console.warn("pg_stat_statements unavailable", error.code ?? "unknown");
      }
      await admin.query("BEGIN");
      try {
        await admin.query(`CREATE SCHEMA "${id}"`);
        await admin.query(`CREATE TABLE "${id}".benchmark_scope (id text PRIMARY KEY)`);
        await admin.query(`INSERT INTO "${id}".benchmark_scope VALUES ($1)`, [id]);
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
      await runner({
        dbClient: admin, dir: fileURLToPath(new URL("../packages/database/migrations/", import.meta.url)),
        schema: id, migrationsSchema: id, migrationsTable: "schema_migrations", direction: "up",
        ignorePattern: "(?![^.].*\\.sql$).*", log: () => {}, singleTransaction: true, checkOrder: true, noLock: true,
      });
    },
    async cleanup() {
      const { rows: [marker] } = await admin.query("SELECT to_regclass($1) IS NOT NULL AS marked", [id + ".benchmark_scope"]);
      if (!marker.marked) return false;
      const { rows } = await admin.query(`SELECT id FROM "${id}".benchmark_scope`);
      if (rows.length !== 1 || rows[0].id !== id) throw new Error("Benchmark ownership marker did not match.");
      for await (const keys of redis.scanIterator({ MATCH: id + ":*" })) {
        const owned = keys.filter((key) => key.startsWith(id + ":"));
        if (owned.length) await redis.unlink(owned);
      }
      await admin.query(`DROP SCHEMA "${id}" CASCADE`);
      return true;
    },
    async close() {
      redis.destroy();
      admin.release(true);
      await adminPool.end();
    },
  };
}
