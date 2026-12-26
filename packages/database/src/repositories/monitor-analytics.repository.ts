import type { Pool } from "pg";
import type {
  AnalyticsCoverage, MonitorAnalytics, MonitorAnalyticsBucket, MonitorAnalyticsCounts, MonitorAnalyticsSummary, MonitorStatusCodeCount,
} from "../types/monitor-analytics.types.js";

import {
  analyticsBounds, analyticsWindowColumns, checkBucketColumns, checkBucketSeries, checkRollups,
  checkSampleColumns, checkSummaryColumns, parseAnalyticsCount, parseCheckCounts,
  type AnalyticsWindow, type CheckCountTexts,
} from "./check-analytics.sql.js";

type RawSummary = Omit<MonitorAnalyticsSummary,
  keyof MonitorAnalyticsCounts | "latency_sample_count" | "p50_response_time_ms" | "p95_response_time_ms" | "p99_response_time_ms"
> & CheckCountTexts & {
  latency_sample_count: string;
  latency_percentiles: [number, number, number] | null;
};
type RawBucket = Omit<MonitorAnalyticsBucket, keyof MonitorAnalyticsCounts> & CheckCountTexts;
type RawStatusCodeCount = Omit<MonitorStatusCodeCount, "count"> & { count: string };

interface AnalyticsRow extends AnalyticsCoverage {
  monitor_id: string;
  summary: RawSummary;
  status_code_distribution: RawStatusCodeCount[] | null;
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
    `WITH ${analyticsBounds("$3", "$4", "$5")}, owned_monitor AS (
       SELECT id FROM monitors WHERE user_id = $1 AND id = $2
     ), checks AS MATERIALIZED (
       SELECT c.status_code, ${checkSampleColumns}
       FROM owned_monitor AS m JOIN monitor_checks AS c ON c.monitor_id = m.id
       CROSS JOIN bounds AS b
       WHERE c.scheduled_at >= b.starts_at AND c.scheduled_at < b.ends_at
     ), ${checkRollups("owned_monitor", true)}, summary AS (
       SELECT ${checkSummaryColumns}, min_response_time_ms, max_response_time_ms,
         CASE WHEN NOT b.includes_archive THEN (
           SELECT percentile_cont(ARRAY[0.50, 0.95, 0.99]::double precision[])
             WITHIN GROUP (ORDER BY latency_ms) FROM checks
         ) END AS latency_percentiles
       FROM total_counts CROSS JOIN bounds AS b
     ), status_counts AS (
       SELECT status_code, count(*)::text AS count FROM checks GROUP BY status_code
     ), buckets AS (
       SELECT ${checkBucketColumns}, c.p95_response_time_ms ${checkBucketSeries}
     )
     SELECT m.id AS monitor_id, to_jsonb(s) AS summary, ${analyticsWindowColumns},
       CASE WHEN NOT b.includes_archive THEN
         coalesce((SELECT jsonb_agg(sc ORDER BY sc.status_code NULLS LAST) FROM status_counts AS sc), '[]'::jsonb)
       END AS status_code_distribution,
       coalesce((SELECT jsonb_agg(series ORDER BY series.bucket_start) FROM buckets AS series), '[]'::jsonb)
         AS time_series
     FROM owned_monitor AS m CROSS JOIN summary AS s CROSS JOIN bounds AS b`,
    [userId, monitorId, from, to, bucketSeconds],
  );
  if (!row) return null;

  const { latency_sample_count, latency_percentiles, ...summary } = row.summary;
  const [p50, p95, p99] = latency_percentiles ?? [null, null, null];
  return {
    monitor_id: row.monitor_id,
    from: row.from,
    to: row.to,
    raw_available_from: row.raw_available_from,
    bucket_seconds: row.bucket_seconds,
    summary: {
      ...summary,
      ...parseCheckCounts(summary),
      latency_sample_count: parseAnalyticsCount(latency_sample_count),
      p50_response_time_ms: p50,
      p95_response_time_ms: p95,
      p99_response_time_ms: p99,
    },
    status_code_distribution: row.status_code_distribution?.map(({ status_code, count }) => ({
      status_code, count: parseAnalyticsCount(count),
    })) ?? null,
    time_series: row.time_series.map((bucket) => ({ ...bucket, ...parseCheckCounts(bucket) })),
  };
}
