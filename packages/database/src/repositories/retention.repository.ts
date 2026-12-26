import type { Pool, PoolClient } from "pg";
import type { MonitorDailyStats } from "../types/retention.types.js";

export class ArchivedMonitorCheckError extends Error {
  constructor() {
    super("The scheduled check slot has been closed for archival.");
    this.name = "ArchivedMonitorCheckError";
  }
}

export class RawCheckHistoryUnavailableError extends Error {
  constructor(readonly availableFrom: string) {
    super("The requested window includes archived checks.");
    this.name = "RawCheckHistoryUnavailableError";
  }
}

type Queryable = Pick<Pool, "query">;

const utcCutoff = "(archive_before::timestamp AT TIME ZONE 'UTC')";

async function readArchivedSlot(db: Queryable, scheduledAt: string | Date, lock: "" | "FOR SHARE"): Promise<boolean> {
  const { rows: [row] } = await db.query<{ archived: boolean }>(
    `SELECT coalesce($1::timestamptz < ${utcCutoff}, FALSE) AS archived
     FROM monitor_check_retention WHERE singleton ${lock}`,
    [scheduledAt],
  );
  if (!row) throw new Error("Monitor check retention state is missing.");
  return row.archived;
}

export function isMonitorCheckArchived(db: Queryable, scheduledAt: string | Date): Promise<boolean> {
  return readArchivedSlot(db, scheduledAt, "");
}

/** Writers share this row lock until commit. Advancing the cutoff waits for all preceding writers. */
export async function guardMonitorCheckInsert(client: PoolClient, scheduledAt: string | Date): Promise<void> {
  if (await readArchivedSlot(client, scheduledAt, "FOR SHARE")) throw new ArchivedMonitorCheckError();
}

export function rawCheckWindow(start: "$2" | "$3"): string {
  return `raw_window AS (
    SELECT to_char(archive_before, 'YYYY-MM-DD') AS unavailable_before
    FROM monitor_check_retention WHERE singleton AND ${start}::timestamptz < ${utcCutoff}
  )`;
}

export function assertRawCheckHistoryAvailable(unavailableBefore: string | null): void {
  if (unavailableBefore !== null) {
    throw new RawCheckHistoryUnavailableError(unavailableBefore + "T00:00:00.000Z");
  }
}

/** The caller keeps this connection checked out until the run finishes. Closing it releases the lock. */
export async function tryAcquireRetentionLock(client: PoolClient): Promise<boolean> {
  const { rows: [{ acquired }] } = await client.query<{ acquired: boolean }>(
    "SELECT pg_try_advisory_lock(hashtext('argus-monitor-check-retention'), hashtext(current_schema())) AS acquired",
  );
  return acquired;
}

export async function readRetentionCutoffs(
  db: Queryable,
  now: Date,
  rawDays: number,
  aggregateDays: number,
) {
  const { rows: [row] } = await db.query<{ rawCutoff: string; aggregateCutoff: string }>(
    `SELECT to_char(greatest(archive_before, ($1::timestamptz AT TIME ZONE 'UTC')::date - $2::integer),
       'YYYY-MM-DD') AS "rawCutoff",
       to_char(($1::timestamptz AT TIME ZONE 'UTC')::date - $3::integer, 'YYYY-MM-DD') AS "aggregateCutoff"
     FROM monitor_check_retention WHERE singleton`,
    [now, rawDays, aggregateDays],
  );
  if (!row) throw new Error("Monitor check retention state is missing.");
  return row;
}

export async function advanceMonitorCheckCutoff(client: PoolClient, cutoff: string): Promise<void> {
  await client.query(
    `UPDATE monitor_check_retention SET archive_before = $1::date
     WHERE singleton AND (archive_before IS NULL OR archive_before < $1::date)`,
    [cutoff],
  );
}

export async function archiveMonitorCheckBatch(client: PoolClient, cutoff: string, limit: number) {
  const { rows: [row] } = await client.query<{ selected: number; aggregatedDays: number; deleted: number }>(
    `WITH batch AS MATERIALIZED (
       SELECT c.id, c.monitor_id, (c.scheduled_at AT TIME ZONE 'UTC')::date AS bucket_date,
         c.is_success, CASE WHEN c.is_success THEN c.response_time_ms END AS latency_ms
       FROM monitor_checks AS c CROSS JOIN monitor_check_retention AS r
       WHERE r.singleton AND r.archive_before IS NOT NULL
         AND c.scheduled_at < (least(r.archive_before, $1::date)::timestamp AT TIME ZONE 'UTC')
       ORDER BY c.scheduled_at, c.id LIMIT $2 FOR UPDATE OF c
     ), aggregated AS (
       INSERT INTO monitor_daily_stats AS s (
         monitor_id, bucket_date, total_checks, successful_checks, failed_checks, latency_sample_count,
         total_response_time_ms, min_response_time_ms, max_response_time_ms
       )
       SELECT monitor_id, bucket_date, count(*), count(*) FILTER (WHERE is_success),
         count(*) FILTER (WHERE NOT is_success), count(latency_ms), coalesce(sum(latency_ms), 0),
         min(latency_ms), max(latency_ms)
       FROM batch GROUP BY monitor_id, bucket_date
       ON CONFLICT (monitor_id, bucket_date) DO UPDATE SET
         total_checks = s.total_checks + excluded.total_checks,
         successful_checks = s.successful_checks + excluded.successful_checks,
         failed_checks = s.failed_checks + excluded.failed_checks,
         latency_sample_count = s.latency_sample_count + excluded.latency_sample_count,
         total_response_time_ms = s.total_response_time_ms + excluded.total_response_time_ms,
         min_response_time_ms = least(s.min_response_time_ms, excluded.min_response_time_ms),
         max_response_time_ms = greatest(s.max_response_time_ms, excluded.max_response_time_ms),
         updated_at = statement_timestamp()
       RETURNING monitor_id, bucket_date
     ), deleted AS (
       DELETE FROM monitor_checks AS c USING batch AS b, aggregated AS a
       WHERE c.id = b.id AND a.monitor_id = b.monitor_id AND a.bucket_date = b.bucket_date
       RETURNING c.id
     )
     SELECT (SELECT count(*)::int FROM batch) AS selected,
       (SELECT count(*)::int FROM aggregated) AS "aggregatedDays",
       (SELECT count(*)::int FROM deleted) AS deleted`,
    [cutoff, limit],
  );
  if (row.selected !== row.deleted) throw new Error("Monitor check archival did not delete exactly its aggregated batch.");
  return row;
}

// Every candidate day is closed to new writes. Keep its aggregate while any raw checks remain for that day.
const noRemainingRawChecks = `NOT EXISTS (
  SELECT 1 FROM monitor_checks AS c WHERE c.monitor_id = s.monitor_id
    AND c.scheduled_at >= (s.bucket_date::timestamp AT TIME ZONE 'UTC')
    AND c.scheduled_at < ((s.bucket_date + 1)::timestamp AT TIME ZONE 'UTC')
)`;

export async function deleteExpiredDailyStatsBatch(client: PoolClient, cutoff: string, limit: number): Promise<number> {
  const { rowCount } = await client.query(
    `WITH batch AS MATERIALIZED (
       SELECT s.monitor_id, s.bucket_date
       FROM monitor_daily_stats AS s CROSS JOIN monitor_check_retention AS r
       WHERE r.singleton AND s.bucket_date < least($1::date, r.archive_before)
         AND r.archive_before IS NOT NULL AND ${noRemainingRawChecks}
       ORDER BY s.bucket_date, s.monitor_id LIMIT $2 FOR UPDATE OF s
     )
     DELETE FROM monitor_daily_stats AS s USING batch AS b
     WHERE s.monitor_id = b.monitor_id AND s.bucket_date = b.bucket_date`,
    [cutoff, limit],
  );
  return rowCount ?? 0;
}

export async function previewRetention(db: Queryable, rawCutoff: string, aggregateCutoff: string, limit: number) {
  const { rows: [row] } = await db.query<{ raw: number; daily: number }>(
    `SELECT
       (SELECT count(*)::int FROM (
         SELECT 1 FROM monitor_checks WHERE scheduled_at < ($1::date::timestamp AT TIME ZONE 'UTC') LIMIT $3
       ) AS raw_checks) AS raw,
       (SELECT count(*)::int FROM (
         SELECT 1 FROM monitor_daily_stats AS s WHERE s.bucket_date < least($2::date, $1::date)
           AND ${noRemainingRawChecks} LIMIT $3
       ) AS daily_stats) AS daily`,
    [rawCutoff, aggregateCutoff, limit],
  );
  return row;
}

function publishedOutboxCandidates(archiveCutoff: string) {
  return `FROM outbox_events AS event
    WHERE event.published_at < $1::timestamptz AND event.failed_at IS NULL AND event.claim_token IS NULL
      AND CASE event.event_type
        WHEN 'CHECK_SCHEDULED' THEN
          CASE WHEN event.payload->>'scheduledAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
            AND pg_input_is_valid(event.payload->>'scheduledAt', 'timestamptz')
            THEN (event.payload->>'scheduledAt')::timestamptz < (${archiveCutoff}) END
        WHEN 'INCIDENT_OPENED' THEN ${terminalNotification("OPENED")}
        WHEN 'INCIDENT_RESOLVED' THEN ${terminalNotification("RESOLVED")}
        ELSE FALSE
      END`;
}

function terminalNotification(eventType: "OPENED" | "RESOLVED") {
  return `EXISTS (
    SELECT 1 FROM notifications AS notice
    WHERE notice.id = CASE WHEN pg_input_is_valid(event.deduplication_key, 'uuid') THEN event.deduplication_key::uuid END
      AND notice.id::text = event.payload->>'notificationId' AND notice.incident_id::text = event.payload->>'incidentId'
      AND notice.event_type = '${eventType}' AND notice.channel = 'EMAIL'
      AND notice.status IN ('SENT', 'SUPPRESSED') AND notice.completed_at < $1::timestamptz
  )`;
}

/** Keep publication evidence until it can no longer support execution or delivery reconciliation. */
export async function deletePublishedOutboxBatch(client: PoolClient, before: Date, limit: number): Promise<number> {
  const archiveCutoff = `SELECT ${utcCutoff} FROM monitor_check_retention WHERE singleton`;
  const { rowCount } = await client.query(
    `WITH batch AS MATERIALIZED (
       SELECT event.id ${publishedOutboxCandidates(archiveCutoff)}
       ORDER BY event.published_at, event.id LIMIT $2 FOR UPDATE OF event SKIP LOCKED
     )
     DELETE FROM outbox_events AS event USING batch WHERE event.id = batch.id`,
    [before, limit],
  );
  return rowCount ?? 0;
}

export async function previewPublishedOutbox(db: Queryable, before: Date, limit: number, plannedRawCutoff: string): Promise<number> {
  const { rows: [row] } = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM (
       SELECT 1 ${publishedOutboxCandidates("$3::date::timestamp AT TIME ZONE 'UTC'")}
       ORDER BY event.published_at, event.id LIMIT $2
     ) AS candidates`,
    [before, limit, plannedRawCutoff],
  );
  return row.count;
}

export async function listMonitorDailyStats(
  db: Queryable,
  userId: string,
  monitorId: string,
  from: string,
  to: string,
): Promise<MonitorDailyStats[]> {
  const { rows } = await db.query<MonitorDailyStats>(
    `SELECT s.monitor_id, to_char(s.bucket_date, 'YYYY-MM-DD') AS bucket_date,
       s.total_checks::text, s.successful_checks::text, s.failed_checks::text, s.latency_sample_count::text,
       s.total_response_time_ms::text, s.min_response_time_ms, s.max_response_time_ms, s.created_at, s.updated_at,
       (100.0 * s.successful_checks / s.total_checks)::double precision AS uptime_percentage,
       (s.total_response_time_ms::numeric / nullif(s.latency_sample_count, 0))::double precision AS avg_response_time_ms
     FROM monitor_daily_stats AS s JOIN monitors AS m ON m.id = s.monitor_id
     WHERE m.user_id = $1 AND s.monitor_id = $2 AND s.bucket_date >= $3::date AND s.bucket_date < $4::date
     ORDER BY s.bucket_date`,
    [userId, monitorId, from, to],
  );
  return rows;
}
