import os from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  listMonitorCheckHistory, listNotificationsByUser, readDashboardOverview, findMonitorAnalytics,
} from "../packages/database/dist/index.js";

const exec = promisify(execFile);

export function quantiles(input) {
  if (!input.length) return null;
  const data = [...input].sort((a, b) => a - b);
  const value = (percent) => data[Math.min(data.length - 1, Math.ceil(data.length * percent) - 1)];
  return { p50: value(0.5), p95: value(0.95), p99: value(0.99), max: data.at(-1) };
}

export function host() {
  return {
    platform: `${process.platform} ${os.release()} ${process.arch}`, node: process.version,
    cpu: os.cpus()[0]?.model?.trim(), logicalCpus: os.cpus().length,
    availableParallelism: os.availableParallelism(), ramBytes: os.totalmem(), availableRamBytes: os.freemem(),
  };
}

function hostTimes() {
  return os.cpus().reduce((sum, { times }) => ({
    idle: sum.idle + times.idle, total: sum.total + Object.values(times).reduce((a, b) => a + b),
  }), { idle: 0, total: 0 });
}

async function dockerStats() {
  try {
    const { stdout } = await exec("docker", ["stats", "--no-stream", "--format", "{{json .}}",
      "argus-benchmarks-postgres-1", "argus-benchmarks-redis-1"], { windowsHide: true, timeout: 6000 });
    return stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return null;
  }
}

export function sampler(db, infra, config, pools, queueSnapshot, onSample) {
  const samples = [];
  const abort = new AbortController();
  let cpu = process.cpuUsage();
  let time = performance.now();
  let osTimes = hostTimes();

  async function run() {
    while (!abort.signal.aborted) {
      const timestamp = Date.now();
      const thisTime = performance.now();
      const thisCpu = process.cpuUsage();
      const nowOs = hostTimes();
      const duration = thisTime - time;
      const hostTotal = nowOs.total - osTimes.total;
      const processCpuPercent = (thisCpu.user + thisCpu.system - cpu.user - cpu.system) / (1000 * duration) * 100;
      const hostCpuPercent = hostTotal > 0 ? 100 * (1 - (nowOs.idle - osTimes.idle) / hostTotal) : null;
      cpu = thisCpu; time = thisTime; osTimes = nowOs;
      try {
        const queryStarted = performance.now();
        const { rows: [pg] } = await db.query(`SELECT count(*)::int AS connections,
          count(*) FILTER (WHERE state = 'active' AND pid <> pg_backend_pid())::int AS active,
          count(*) FILTER (WHERE state = 'idle')::int AS idle,
          count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS lockWaiters,
          count(*) FILTER (WHERE wait_event_type = 'Lock' AND application_name = $2)::int AS schedulerLockWaiters,
          current_setting('max_connections')::int AS max_connections
          FROM pg_stat_activity WHERE datname = current_database() AND application_name LIKE $1`, [config.id + ":%", config.id + ":scheduler"]);
        const dbProbeMs = performance.now() - queryStarted;
        const [redisMemory, queue] = await Promise.all([infra.redis.info("memory"), queueSnapshot?.()]);
        const sample = {
          timestamp, hostCpuPercent, processCpuPercent: duration > 100 ? processCpuPercent : null,
          processRssBytes: process.memoryUsage.rss(), availableRamBytes: os.freemem(), ...pg, dbProbeMs,
          redisBytes: Number(/^used_memory:(\d+)/m.exec(redisMemory)?.[1]),
          pools: Object.fromEntries(Object.entries(pools).map(([key, pool]) => [key, {
            total: pool.totalCount, waiting: pool.waitingCount, idle: pool.idleCount, max: config["pool-max"],
          }])),
          queue,
        };
        if (config["docker-stats"]) sample.containers = await dockerStats();
        samples.push(sample);
        onSample(sample);
      } catch (error) {
        samples.push({ timestamp, probeError: error.code ?? "unavailable" });
        onSample(samples.at(-1));
      }
      try { await delay(config["sample-ms"], undefined, { signal: abort.signal }); } catch (error) {
        if (!abort.signal.aborted) throw error;
      }
    }
  }
  const running = run();
  return async () => { abort.abort(); await running; return samples; };
}

export async function storage(db) {
  const { rows: [row] } = await db.query(`SELECT pg_database_size(current_database())::float8 AS database_bytes,
    coalesce(sum(pg_total_relation_size(c.oid)) FILTER (WHERE c.relkind = 'r'), 0)::float8 AS schema_bytes,
    pg_total_relation_size('monitor_checks')::float8 AS check_bytes,
    pg_current_wal_insert_lsn()::text AS wal_lsn
    FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = current_schema()`);
  return row;
}

export async function pgCounters(db, supported) {
  if (!supported) return null;
  const { rows } = await db.query(`SELECT queryid::text, query, calls::float8, total_exec_time, rows::float8, shared_blks_hit::float8,
    shared_blks_read::float8, temp_blks_written::float8 FROM pg_stat_statements
    WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND userid = (SELECT oid FROM pg_roles WHERE rolname = current_user) AND toplevel AND queryid IS NOT NULL`);
  return rows;
}

export function pgDelta(before, after) {
  if (!before || !after) return null;
  const known = new Map(before.map((row) => [row.queryid, row]));
  return after.filter((row) => !row.query.includes("FROM pg_stat_statements")).flatMap((row) => {
    const previous = known.get(row.queryid);
    const calls = row.calls - (previous?.calls ?? 0);
    if (calls <= 0) return [];
    const totalMs = Math.max(0, row.total_exec_time - (previous?.total_exec_time ?? 0));
    return [{ queryid: row.queryid, query: row.query, calls, totalMs, meanMs: totalMs / calls,
      sharedReads: row.shared_blks_read - (previous?.shared_blks_read ?? 0),
      tempBlocks: row.temp_blks_written - (previous?.temp_blks_written ?? 0) }];
  }).sort((a, b) => b.totalMs - a.totalMs);
}

export async function plans(db, seeded) {
  const { userId, monitors: [monitorId] } = seeded.readers[0];
  const end = new Date();
  const start = new Date(end.getTime() - 24 * 3600 * 1000);
  const window = { from: start, to: end, bucketSeconds: 3600 };
  let captured;
  const traced = { query: (sql, args) => { captured = [sql, args]; return db.query(sql, args); } };
  const checks = [
    ["dashboard", () => readDashboardOverview(traced, userId, window)],
    ["analytics", () => findMonitorAnalytics(traced, userId, monitorId, window)],
    ["check_history", () => listMonitorCheckHistory(traced, userId, { monitor_id: monitorId, from: start, to: end, limit: 20 })],
    ["notification_history", () => listNotificationsByUser(traced, userId, { from: start, to: end, limit: 20 })],
  ];
  const results = {};
  for (const [name, query] of checks) {
    await query();
    const { rows } = await db.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + captured[0], captured[1]);
    results[name] = rows[0]["QUERY PLAN"][0];
  }
  const { rows: indexes } = await db.query("SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname=current_schema() ORDER BY tablename, indexname");
  return { results, indexes };
}
