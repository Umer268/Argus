import type { Pool } from "pg";
import type {
  DashboardCheckSummary, DashboardIncidentSummary, DashboardMonitorSummary, DashboardOverview, DashboardTimeBucket,
} from "../types/dashboard.types.js";
import type { MonitorAnalyticsCounts } from "../types/monitor-analytics.types.js";
import {
  checkBucketColumns, checkBucketSeries, checkMetrics, checkSampleColumns, parseAnalyticsCount, parseCheckCounts,
  type AnalyticsWindow, type CheckCountTexts,
} from "./check-analytics.sql.js";
import { monitorCheckErrorTypes } from "./monitor-check.repository.js";
import { assertRawCheckHistoryAvailable, rawCheckWindow } from "./retention.repository.js";

type CountTexts<T> = Record<keyof T, string>;
type RawCheckSummary = Omit<DashboardCheckSummary, keyof MonitorAnalyticsCounts | "latency_sample_count">
  & CheckCountTexts & { latency_sample_count: string };

type DashboardRow = Omit<DashboardOverview, "monitor_summary" | "check_summary" | "incident_summary" | "time_series"> & {
  unavailable_before: string | null;
  monitor_summary: CountTexts<DashboardMonitorSummary>;
  check_summary: RawCheckSummary;
  incident_summary: CountTexts<DashboardIncidentSummary>;
  time_series: (Omit<DashboardTimeBucket, keyof MonitorAnalyticsCounts> & CheckCountTexts)[];
};

export async function readDashboardOverview(
  db: Pick<Pool, "query">,
  userId: string,
  { from, to, bucketSeconds }: AnalyticsWindow,
): Promise<DashboardOverview> {
  // Check and incident rows are aggregated independently from the same owned monitor set and statement snapshot.
  const { rows: [row] } = await db.query<DashboardRow>(
    `WITH ${rawCheckWindow("$2")}, owned_monitors AS MATERIALIZED (
       SELECT m.id, m.name, m.is_active, coalesce(s.status, 'UNKNOWN') AS status,
         s.last_checked_at, s.last_response_time_ms, s.last_status_code
       FROM monitors AS m LEFT JOIN monitor_states AS s ON s.monitor_id = m.id
       WHERE m.user_id = $1 AND m.deleted_at IS NULL
     ), bounds AS (
       SELECT $2::timestamptz AS starts_at, $3::timestamptz AS ends_at,
         make_interval(secs => $4::integer) AS step
     ), monitor_summary AS (
       SELECT count(*)::text AS total_monitors,
         (count(*) FILTER (WHERE is_active))::text AS active_monitors,
         (count(*) FILTER (WHERE NOT is_active))::text AS paused_monitors,
         (count(*) FILTER (WHERE is_active AND status = 'UP'))::text AS up_monitors,
         (count(*) FILTER (WHERE is_active AND status = 'DOWN'))::text AS down_monitors,
         (count(*) FILTER (WHERE is_active AND status = 'SUSPECT'))::text AS suspect_monitors,
         (count(*) FILTER (WHERE is_active AND status = 'UNKNOWN'))::text AS unknown_monitors
       FROM owned_monitors
     ), checks AS MATERIALIZED (
       SELECT ${checkSampleColumns}
       FROM owned_monitors AS m JOIN monitor_checks AS c ON c.monitor_id = m.id
       CROSS JOIN bounds AS b
       WHERE c.scheduled_at >= b.starts_at AND c.scheduled_at < b.ends_at AND NOT EXISTS (SELECT 1 FROM raw_window)
     ), check_summary AS (
       SELECT ${checkMetrics}, count(latency_ms)::text AS latency_sample_count,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_response_time_ms
       FROM checks
     ), bucket_counts AS (
       SELECT bucket_start, ${checkMetrics} FROM checks GROUP BY bucket_start
     ), buckets AS (
       SELECT ${checkBucketColumns} ${checkBucketSeries}
     ), incident_summary AS (
       SELECT
         (SELECT count(*)::text FROM owned_monitors AS m JOIN incidents AS i ON i.monitor_id = m.id
          WHERE i.resolved_at IS NULL) AS open_incidents,
         (SELECT count(*)::text FROM owned_monitors AS m JOIN incidents AS i ON i.monitor_id = m.id
          CROSS JOIN bounds AS b
          WHERE i.detected_at >= b.starts_at AND i.detected_at < b.ends_at) AS opened_incidents,
         (SELECT count(*)::text FROM owned_monitors AS m JOIN incidents AS i ON i.monitor_id = m.id
          CROSS JOIN bounds AS b
          WHERE i.resolution_reason = 'RECOVERED'
            AND i.resolved_at >= b.starts_at AND i.resolved_at < b.ends_at) AS recovered_incidents
     ), recent_incidents AS (
       SELECT i.id, m.id AS monitor_id, m.name AS monitor_name,
         to_char(i.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,
         to_char(i.detected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS detected_at,
         to_char(i.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS resolved_at,
         CASE WHEN i.resolved_at IS NULL THEN 'OPEN' ELSE 'CLOSED' END AS status,
         CASE WHEN i.failure_reason = ANY($5::text[]) THEN i.failure_reason ELSE 'UNKNOWN' END AS failure_reason,
         i.resolution_reason
       FROM owned_monitors AS m CROSS JOIN LATERAL (
         SELECT i.id, i.started_at, i.detected_at, i.resolved_at, i.failure_reason, i.resolution_reason
         FROM incidents AS i WHERE i.monitor_id = m.id
         ORDER BY i.detected_at DESC, i.id DESC LIMIT 5
       ) AS i
       ORDER BY i.detected_at DESC, i.id DESC LIMIT 5
     ), attention AS (
       SELECT id AS monitor_id, name AS monitor_name, status, last_checked_at, last_response_time_ms, last_status_code,
         CASE status WHEN 'DOWN' THEN 1 WHEN 'SUSPECT' THEN 2 ELSE 3 END AS priority
       FROM owned_monitors WHERE is_active AND status IN ('DOWN', 'SUSPECT', 'UNKNOWN')
       ORDER BY priority, last_checked_at DESC NULLS LAST, monitor_id LIMIT 10
     )
     SELECT to_jsonb(m) AS monitor_summary, to_jsonb(c) AS check_summary, to_jsonb(i) AS incident_summary,
       (SELECT unavailable_before FROM raw_window) AS unavailable_before,
       coalesce((SELECT jsonb_agg(r ORDER BY r.detected_at DESC, r.id DESC) FROM recent_incidents AS r), '[]'::jsonb)
         AS recent_incidents,
       coalesce((SELECT jsonb_agg(jsonb_build_object(
           'monitor_id', a.monitor_id, 'monitor_name', a.monitor_name, 'status', a.status,
           'last_checked_at', to_char(a.last_checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'last_response_time_ms', a.last_response_time_ms, 'last_status_code', a.last_status_code
         ) ORDER BY a.priority, a.last_checked_at DESC NULLS LAST, a.monitor_id) FROM attention AS a), '[]'::jsonb)
         AS monitors_requiring_attention,
       (SELECT jsonb_agg(b ORDER BY b.bucket_start) FROM buckets AS b) AS time_series
     FROM monitor_summary AS m CROSS JOIN check_summary AS c CROSS JOIN incident_summary AS i`,
    [userId, from, to, bucketSeconds, monitorCheckErrorTypes],
  );

  assertRawCheckHistoryAvailable(row.unavailable_before);
  const monitors = row.monitor_summary;
  const incidents = row.incident_summary;
  return {
    monitor_summary: {
      total_monitors: parseAnalyticsCount(monitors.total_monitors),
      active_monitors: parseAnalyticsCount(monitors.active_monitors),
      paused_monitors: parseAnalyticsCount(monitors.paused_monitors),
      up_monitors: parseAnalyticsCount(monitors.up_monitors),
      down_monitors: parseAnalyticsCount(monitors.down_monitors),
      suspect_monitors: parseAnalyticsCount(monitors.suspect_monitors),
      unknown_monitors: parseAnalyticsCount(monitors.unknown_monitors),
    },
    check_summary: {
      ...row.check_summary,
      ...parseCheckCounts(row.check_summary),
      latency_sample_count: parseAnalyticsCount(row.check_summary.latency_sample_count),
    },
    incident_summary: {
      open_incidents: parseAnalyticsCount(incidents.open_incidents),
      opened_incidents: parseAnalyticsCount(incidents.opened_incidents),
      recovered_incidents: parseAnalyticsCount(incidents.recovered_incidents),
    },
    recent_incidents: row.recent_incidents,
    monitors_requiring_attention: row.monitors_requiring_attention,
    time_series: row.time_series.map((bucket) => ({ ...bucket, ...parseCheckCounts(bucket) })),
  };
}
