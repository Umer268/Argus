import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createNotificationIdempotencyKey } from "../packages/email/dist/index.js";
import { previewPublishedOutbox } from "../packages/database/dist/index.js";
import { renderIncidentOpenedEmail, renderIncidentResolvedEmail } from "../apps/notification-worker/dist/email/email.templates.js";

const relations = ["monitor_checks", "monitor_daily_stats", "outbox_events", "notifications", "incidents"];
const monthSeconds = 30 * 86400;
const mib = (bytes) => (bytes / 2 ** 20).toFixed(2);
const gib = (bytes) => (bytes / 2 ** 30).toFixed(2);
const envelope = "Argus Benchmark <alerts@example.test>";

async function buildStorageFixture(db) {
  await db.query(`INSERT INTO outbox_events (id, event_type, deduplication_key, payload, created_at, next_attempt_at, attempts, published_at)
    SELECT outbox_event_id, 'CHECK_SCHEDULED', monitor_id::text || ':' || slot,
      jsonb_build_object('monitorId', monitor_id, 'scheduledAt', slot, 'configVersion', config_version),
      scheduled_at, scheduled_at, 1, scheduled_at + interval '500 milliseconds'
    FROM monitor_checks
    CROSS JOIN LATERAL (SELECT to_char(scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS slot) t
    ORDER BY scheduled_at, monitor_id`);
  await db.query(`WITH metrics AS (
      SELECT monitor_id, count(*) AS total, count(*) FILTER (WHERE is_success) AS successful,
        count(response_time_ms) FILTER (WHERE is_success) AS samples,
        coalesce(sum(response_time_ms) FILTER (WHERE is_success),0) AS duration,
        min(response_time_ms) FILTER (WHERE is_success) AS minimum,
        max(response_time_ms) FILTER (WHERE is_success) AS maximum
      FROM monitor_checks GROUP BY monitor_id
    )
    INSERT INTO monitor_daily_stats (
      monitor_id, bucket_date, total_checks, successful_checks, failed_checks, latency_sample_count,
      total_response_time_ms, min_response_time_ms, max_response_time_ms
    )
    SELECT monitor_id, (statement_timestamp() AT TIME ZONE 'UTC')::date - age,
      total, successful, total - successful, samples, duration, minimum, maximum
    FROM metrics CROSS JOIN generate_series(31, 90) age ORDER BY age DESC, monitor_id`);

  const { rows } = await db.query(`SELECT n.id, n.incident_id, n.event_type, n.recipient, n.created_at,
      i.monitor_id, i.started_at, i.detected_at, i.resolved_at, i.failure_reason
    FROM notifications n JOIN incidents i ON i.id = n.incident_id ORDER BY n.created_at, n.id`);
  for (const row of rows) {
    const template = {
      incidentId: row.incident_id, monitorId: row.monitor_id, startedAt: row.started_at.toISOString(),
      detectedAt: row.detected_at.toISOString(), resolvedAt: row.resolved_at?.toISOString() ?? null, failureReason: row.failure_reason,
    };
    const rendered = (row.event_type === "OPENED" ? renderIncidentOpenedEmail : renderIncidentResolvedEmail)(template);
    const prepared = { ...rendered, sender: envelope, recipient: row.recipient,
      idempotencyKey: createNotificationIdempotencyKey(row.id) };
    await db.query(`UPDATE notifications SET status='SENT', template_data=$2::jsonb, prepared_email=$3::jsonb,
      attempts=1, first_attempt_at=created_at, sent_at=completed_at, last_error=NULL, provider_message_id=$4 WHERE id=$1`,
    [row.id, JSON.stringify(template), JSON.stringify(prepared), randomUUID()]);
    await db.query(`INSERT INTO outbox_events (event_type, deduplication_key, payload, created_at, next_attempt_at, attempts, published_at)
      VALUES ($1,$2,$3::jsonb,$4,$4,1,$4)`,
    ["INCIDENT_" + row.event_type, row.id, JSON.stringify({ incidentId: row.incident_id, notificationId: row.id }), row.created_at]);
  }
}

async function retentionPlans(db) {
  await db.query("ANALYZE outbox_events");
  await db.query("ANALYZE notifications");
  let statement;
  const recorder = { query: (sql, values) => { statement = [sql, values]; return db.query(sql, values); } };
  const before = new Date(Date.now() - 12 * 60 * 60_000);
  await previewPublishedOutbox(recorder, before, 1000, new Date().toISOString().slice(0, 10));
  const [sql, values] = statement;
  const client = await db.connect();
  const explain = async () => (await client.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql, values)).rows[0]["QUERY PLAN"][0];
  try {
    await client.query("BEGIN READ ONLY");
    const indexed = await explain();
    await client.query("SET LOCAL enable_indexscan = off");
    await client.query("SET LOCAL enable_indexonlyscan = off");
    await client.query("SET LOCAL enable_bitmapscan = off");
    const sequential = await explain();
    return { indexed, sequential };
  } finally {
    try { await client.query("ROLLBACK"); } finally { client.release(); }
  }
}

export async function measureStorage(db, config, output) {
  await buildStorageFixture(db);
  const cleanupPlans = await retentionPlans(db);
  await writeFile(join(output, "retention-plans.json"), JSON.stringify(cleanupPlans, null, 2) + "\n");
  const tableMeasurements = {};
  for (const name of relations) {
    const { rows: [row] } = await db.query(`SELECT
      (SELECT count(*)::float8 FROM "${name}") AS rows,
      pg_table_size($1)::float8 AS table_bytes,
      pg_indexes_size($1)::float8 AS index_bytes,
      pg_total_relation_size($1)::float8 AS total_bytes`, [name]);
    tableMeasurements[name] = { ...row, perRow: row.rows > 0 ? row.total_bytes / row.rows : null };
  }
  const { rows: indexSizes } = await db.query(`SELECT parent.relname AS relation, idx.relname AS index,
    pg_relation_size(idx.oid)::float8 AS bytes FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid JOIN pg_class parent ON parent.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = parent.relnamespace
    WHERE n.nspname = current_schema() AND parent.relname = ANY($1::text[])
    ORDER BY parent.relname, idx.relname`, [relations]);
  let observed;
  if (config["wal-run"]) {
    const trial = JSON.parse(await readFile(new URL("./results/" + config["wal-run"] + "/summary.json", import.meta.url), "utf8"));
    const pipeline = trial.pipeline;
    if (trial.config.mode !== "pipeline" || trial.stopped || trial.timingDiscontinuity || !pipeline?.backlogDrained ||
        !pipeline.counts.persisted || pipeline.counts.persisted !== pipeline.counts.due ||
        Object.values(pipeline.infraErrors).some((count) => count !== 0) || !(trial.walBytes > 0)) {
      throw new Error("Storage projections require a complete standalone pipeline run with measured WAL.");
    }
    // WAL spans warm-up and drain. The finalized worker ledger includes those checks.
    let persisted = trial.pipeline.persistedIncludingWarmupAndDrain;
    if (persisted === undefined) {
      persisted = 0;
      const traceFile = new URL("./results/" + config["wal-run"] + "/traces.ndjson", import.meta.url);
      const input = createInterface({ input: createReadStream(traceFile), crlfDelay: Infinity });
      for await (const line of input) {
        if (line && ["stored", "historical"].includes(JSON.parse(line).outcome)) persisted++;
      }
    }
    if (!persisted) throw new Error("The selected WAL run has no persisted check outcomes.");
    observed = {
      runId: config["wal-run"], observedWalBytes: trial.walBytes, totalCompletions: persisted,
      walBytesPerCompletion: trial.walBytes / persisted,
      redisP95Bytes: trial.metrics.redisBytes?.p95,
      peakRedisBytes: trial.metrics.redisBytes?.max,
    };
  }
  const projections = [];
  const incidentsPerMonitorMonth = 2;
  for (const monitors of [100, 500, 1_000, 5_000]) {
    for (const intervalSeconds of [30, 60, 300]) {
      const checks = monitors * monthSeconds / intervalSeconds;
      const incidents = monitors * incidentsPerMonitorMonth;
      const notifications = incidents * 2;
      const raw = checks * tableMeasurements.monitor_checks.perRow;
      const outbox = (checks + notifications) * tableMeasurements.outbox_events.perRow;
      const aggregates = monitors * 30 * tableMeasurements.monitor_daily_stats.perRow;
      const incidentHistory = incidents * tableMeasurements.incidents.perRow;
      const noticeHistory = notifications * tableMeasurements.notifications.perRow;
      projections.push({ monitors, intervalSeconds, checks, raw, outbox, aggregates, incidentHistory, noticeHistory,
        database: raw + outbox + aggregates + incidentHistory + noticeHistory,
        walGenerated: observed ? checks * observed.walBytesPerCompletion : null });
    }
  }
  const lines = ["# Argus storage observation", "",
    "PostgreSQL measurements include relation, TOAST where present, and index allocation. The fixture represents historical checks, one published event per check, archived daily rollups, and terminal incident email snapshots with synthetic provider IDs.",
    "", "| Relation | Rows | Table MiB | Index MiB | Total MiB | Bytes/row |", "|---|---:|---:|---:|---:|---:|",
    ...Object.entries(tableMeasurements).map(([name, row]) =>
      `| ${name} | ${row.rows} | ${mib(row.table_bytes)} | ${mib(row.index_bytes)} | ${mib(row.total_bytes)} | ${row.perRow?.toFixed(1)} |`),
    "", "Aged publication preview plans are in retention-plans.json. The second plan intentionally forces a sequential scan for comparison.", "",
    "## 30-day volume estimates", "",
    "Estimates assume uninterrupted scheduling, one check and outbox event per interval, two incidents per monitor-month and two email intents per incident. Aggregate allocation assumes 30 new daily rollups per monitor-month after archival starts. Published monitoring events remain until the raw slot is closed and the configured publication age elapses. Incident and notification history, unresolved records and index bloat accrue separately over time.",
    "", "| Monitors | Interval s | Checks | Raw GiB | Outbox GiB | Daily GiB | Incident/email MiB | DB GiB | WAL generated GiB |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...projections.map((row) => `| ${row.monitors} | ${row.intervalSeconds} | ${row.checks} | ${gib(row.raw)} | ${gib(row.outbox)} | ${gib(row.aggregates)} | ${mib(row.incidentHistory + row.noticeHistory)} | ${gib(row.database)} | ${row.walGenerated === null ? "n/a" : gib(row.walGenerated)} |`),
    "",
    observed ? `WAL estimate uses ${(observed.walBytesPerCompletion).toFixed(1)} bytes per completed job in [${observed.runId}](../${observed.runId}/README.md), including warm-up, drain, and ordinary dedicated-server background writes. WAL generated per month differs from WAL retained by PostgreSQL or archived to backups.` :
      "Use --wal-run with a representative measured pipeline result to estimate WAL generation.", "",
    observed?.redisP95Bytes ? `The selected pipeline observed ${mib(observed.redisP95Bytes)} MiB Redis P95 and ${mib(observed.peakRedisBytes)} MiB sampled peak, including queue metadata and retained jobs.` :
      "Size Redis with queue samples from the intended pipeline load.", "",
    "Size logs using observed production log bytes per day and the log retention policy. Benchmark service logs were suppressed. Keep Redis persistence, backups and log volumes separate from database relation growth. For a database volume targeting 30% operating free space, divide retained database, local WAL and any colocated log allocation by 0.70.", "",
    "The JSON includes individual index allocations and unrounded estimates.", ""];
  await writeFile(join(output, "storage.json"), JSON.stringify({ config, tableMeasurements, indexSizes, observed, projections }, null, 2) + "\n");
  await writeFile(join(output, "README.md"), lines.join("\n"));
}
