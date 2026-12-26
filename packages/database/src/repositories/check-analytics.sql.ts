import type { MonitorAnalyticsCounts } from "../types/monitor-analytics.types.js";

export interface AnalyticsWindow {
  from: Date;
  to: Date;
  bucketSeconds: number;
}

export type CheckCountTexts = Record<keyof MonitorAnalyticsCounts, string>;

const utcTimestampFormat = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const utcDay = (timestamp: string) => `date_trunc('day', ${timestamp} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;

export function analyticsBounds(from: "$2" | "$3", to: "$3" | "$4", bucket: "$4" | "$5"): string {
  return `requested_window AS (
    SELECT ${from}::timestamptz AS requested_start, ${to}::timestamptz AS requested_end,
      archive_before::timestamp AT TIME ZONE 'UTC' AS raw_cutoff,
      make_interval(secs => 86400) AS day_step
    FROM monitor_check_retention WHERE singleton
  ), aligned_window AS (
    SELECT raw_cutoff,
      CASE WHEN requested_start < raw_cutoff AND requested_start <> (${utcDay("requested_start")})
        THEN (${utcDay("requested_start")}) + day_step ELSE requested_start END AS aligned_start,
      CASE WHEN requested_end < raw_cutoff THEN (${utcDay("requested_end")})
        ELSE requested_end END AS ends_at,
      CASE WHEN requested_start < raw_cutoff THEN 86400 ELSE ${bucket}::integer END AS bucket_seconds
    FROM requested_window
  ), bounds AS (
    SELECT least(aligned_start, ends_at) AS starts_at, ends_at, raw_cutoff, bucket_seconds,
      make_interval(secs => bucket_seconds) AS step,
      coalesce(aligned_start < ends_at AND aligned_start < raw_cutoff, false) AS includes_archive
    FROM aligned_window
  )`;
}

export const analyticsWindowColumns = `to_char(b.starts_at AT TIME ZONE 'UTC', '${utcTimestampFormat}') AS "from",
  to_char(b.ends_at AT TIME ZONE 'UTC', '${utcTimestampFormat}') AS "to", b.bucket_seconds,
  to_char(b.raw_cutoff AT TIME ZONE 'UTC', '${utcTimestampFormat}') AS raw_available_from`;

export const checkSampleColumns = `c.is_success,
  CASE WHEN c.is_success THEN c.response_time_ms END AS latency_ms,
  date_bin(b.step, c.scheduled_at, b.starts_at) AS bucket_start`;

const metricColumns = `total_checks, successful_checks, failed_checks, latency_sample_count,
  total_response_time_ms, min_response_time_ms, max_response_time_ms`;

const mergeMetrics = `coalesce(sum(total_checks), 0) AS total_checks,
  coalesce(sum(successful_checks), 0) AS successful_checks,
  coalesce(sum(failed_checks), 0) AS failed_checks,
  coalesce(sum(latency_sample_count), 0) AS latency_sample_count,
  coalesce(sum(total_response_time_ms), 0) AS total_response_time_ms,
  min(min_response_time_ms) AS min_response_time_ms, max(max_response_time_ms) AS max_response_time_ms`;

const percentageAndAverage = `(100.0 * successful_checks / nullif(total_checks, 0))::double precision AS uptime_percentage,
  (total_response_time_ms::numeric / nullif(latency_sample_count, 0))::double precision AS avg_response_time_ms`;

export const checkSummaryColumns = `total_checks::text, successful_checks::text, failed_checks::text,
  latency_sample_count::text, ${percentageAndAverage}`;

export function checkRollups(owned: "owned_monitor" | "owned_monitors", bucketPercentile = false): string {
  // Each batch moves checks into the rollup atomically. Raw rows can still exist
  // before the cutoff and must be counted alongside the already archived rows.
  return `check_parts AS (
    SELECT bucket_start, count(*) AS total_checks,
      count(*) FILTER (WHERE is_success) AS successful_checks,
      count(*) FILTER (WHERE NOT is_success) AS failed_checks,
      count(latency_ms) AS latency_sample_count, coalesce(sum(latency_ms), 0) AS total_response_time_ms,
      min(latency_ms) AS min_response_time_ms, max(latency_ms) AS max_response_time_ms
      ${bucketPercentile ? `, percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)
        FILTER (WHERE bucket_start >= b.raw_cutoff OR b.raw_cutoff IS NULL) AS p95_response_time_ms` : ""}
    FROM checks CROSS JOIN bounds AS b GROUP BY bucket_start
    UNION ALL
    SELECT s.bucket_date::timestamp AT TIME ZONE 'UTC', ${metricColumns}
      ${bucketPercentile ? ", NULL::double precision" : ""}
    FROM monitor_daily_stats AS s CROSS JOIN bounds AS b
    WHERE b.includes_archive AND s.monitor_id = ANY (ARRAY(SELECT id FROM ${owned}))
      AND s.bucket_date >= (b.starts_at AT TIME ZONE 'UTC')::date
      AND s.bucket_date < (least(b.ends_at, b.raw_cutoff) AT TIME ZONE 'UTC')::date
  ), bucket_counts AS (
    SELECT bucket_start, ${mergeMetrics}
      ${bucketPercentile ? ", max(p95_response_time_ms) AS p95_response_time_ms" : ""}
    FROM check_parts GROUP BY bucket_start
  ), total_counts AS (
    SELECT ${mergeMetrics} FROM bucket_counts
  )`;
}

export const checkBucketColumns = `to_char(series.bucket_start AT TIME ZONE 'UTC', '${utcTimestampFormat}') AS bucket_start,
  coalesce(c.total_checks, 0)::text AS total_checks,
  coalesce(c.successful_checks, 0)::text AS successful_checks,
  coalesce(c.failed_checks, 0)::text AS failed_checks,
  ${percentageAndAverage}`;

export const checkBucketSeries = `FROM bounds AS b
  CROSS JOIN LATERAL generate_series(b.starts_at, b.ends_at, b.step) AS series(bucket_start)
  LEFT JOIN bucket_counts AS c ON c.bucket_start = series.bucket_start
  WHERE series.bucket_start < b.ends_at`;

export function parseAnalyticsCount(value: string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError("Monitoring count exceeds the safe integer range.");
  }
  return count;
}

export function parseCheckCounts(counts: CheckCountTexts): MonitorAnalyticsCounts {
  return {
    total_checks: parseAnalyticsCount(counts.total_checks),
    successful_checks: parseAnalyticsCount(counts.successful_checks),
    failed_checks: parseAnalyticsCount(counts.failed_checks),
  };
}
