import type { Pool } from "pg";
import type {
  MonitorAnalytics, MonitorAnalyticsBucket, MonitorAnalyticsCounts, MonitorAnalyticsSummary, MonitorStatusCodeCount,
} from "../types/monitor-analytics.types.js";

import {
  checkBucketColumns, checkBucketSeries, checkMetrics, checkSampleColumns, parseAnalyticsCount, parseCheckCounts,
  type AnalyticsWindow, type CheckCountTexts,
} from "./check-analytics.sql.js";
import { assertRawCheckHistoryAvailable, rawCheckWindow } from "./retention.repository.js";

type RawSummary = Omit<MonitorAnalyticsSummary,
  keyof MonitorAnalyticsCounts | "latency_sample_count" | "p50_response_time_ms" | "p95_response_time_ms" | "p99_response_time_ms"
> & CheckCountTexts & {
  latency_sample_count: string;
  latency_percentiles: [number, number, number] | null;
};
type RawBucket = Omit<MonitorAnalyticsBucket, keyof MonitorAnalyticsCounts> & CheckCountTexts;
type RawStatusCodeCount = Omit<MonitorStatusCodeCount, "count"> & { count: string };

interface AnalyticsRow {
  monitor_id: string;
  unavailable_before: string | null;
  summary: RawSummary;
  status_code_distribution: RawStatusCodeCount[];
  time_series: RawBucket[];
}

export async function findMonitorAnalytics(
  db: Pick<Pool, "query">,
  userId: string,
  monitorId: string,
  { from, to, bucketSeconds }: AnalyticsWindow,
): Promise<MonitorAnalytics | null> {
  // Each aggregate uses the same ownership-filtered rows and PostgreSQL statement snapshot.
  const { rows: [row] } = await db.query<AnalyticsRow>(
    `WITH ${rawCheckWindow("$3")}, owned_monitor AS (
       SELECT id FROM monitors WHERE user_id = $1 AND id = $2
     ), bounds AS (
       SELECT $3::timestamptz AS starts_at, $4::timestamptz AS ends_at,
         make_interval(secs => $5::integer) AS step
     ), checks AS MATERIALIZED (
       SELECT c.status_code, ${checkSampleColumns}
       FROM owned_monitor AS m JOIN monitor_checks AS c ON c.monitor_id = m.id
       CROSS JOIN bounds AS b
       WHERE c.scheduled_at >= b.starts_at AND c.scheduled_at < b.ends_at AND NOT EXISTS (SELECT 1 FROM raw_window)
     ), summary AS (
       SELECT ${checkMetrics},
         min(latency_ms) AS min_response_time_ms,
         max(latency_ms) AS max_response_time_ms,
         count(latency_ms)::text AS latency_sample_count,
         percentile_cont(ARRAY[0.50, 0.95, 0.99]::double precision[])
           WITHIN GROUP (ORDER BY latency_ms) AS latency_percentiles
       FROM checks
     ), status_counts AS (
       SELECT status_code, count(*)::text AS count FROM checks GROUP BY status_code
     ), bucket_counts AS (
       SELECT bucket_start, ${checkMetrics},
         percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_response_time_ms
       FROM checks GROUP BY bucket_start
     ), buckets AS (
       SELECT ${checkBucketColumns}, c.p95_response_time_ms ${checkBucketSeries}
     )
     SELECT m.id AS monitor_id, to_jsonb(s) AS summary,
       (SELECT unavailable_before FROM raw_window) AS unavailable_before,
       coalesce((SELECT jsonb_agg(sc ORDER BY sc.status_code NULLS LAST) FROM status_counts AS sc), '[]'::jsonb)
         AS status_code_distribution,
       (SELECT jsonb_agg(b ORDER BY b.bucket_start) FROM buckets AS b) AS time_series
     FROM owned_monitor AS m CROSS JOIN summary AS s`,
    [userId, monitorId, from, to, bucketSeconds],
  );
  if (!row) return null;
  assertRawCheckHistoryAvailable(row.unavailable_before);

  const { latency_sample_count, latency_percentiles, ...summary } = row.summary;
  const [p50, p95, p99] = latency_percentiles ?? [null, null, null];
  return {
    monitor_id: row.monitor_id,
    summary: {
      ...summary,
      ...parseCheckCounts(summary),
      latency_sample_count: parseAnalyticsCount(latency_sample_count),
      p50_response_time_ms: p50,
      p95_response_time_ms: p95,
      p99_response_time_ms: p99,
    },
    status_code_distribution: row.status_code_distribution.map(({ status_code, count }) => ({
      status_code, count: parseAnalyticsCount(count),
    })),
    time_series: row.time_series.map((bucket) => ({ ...bucket, ...parseCheckCounts(bucket) })),
  };
}
