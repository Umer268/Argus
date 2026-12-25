import type { MonitorAnalyticsCounts } from "../types/monitor-analytics.types.js";

export interface AnalyticsWindow {
  from: Date;
  to: Date;
  bucketSeconds: number;
}

export type CheckCountTexts = Record<keyof MonitorAnalyticsCounts, string>;

export const checkSampleColumns = `c.is_success,
  CASE WHEN c.is_success THEN c.response_time_ms END AS latency_ms,
  date_bin(b.step, c.scheduled_at, b.starts_at) AS bucket_start`;

export const checkMetrics = `count(*)::text AS total_checks,
  (count(*) FILTER (WHERE is_success))::text AS successful_checks,
  (count(*) FILTER (WHERE NOT is_success))::text AS failed_checks,
  (100.0 * (count(*) FILTER (WHERE is_success)) / NULLIF(count(*), 0))::double precision AS uptime_percentage,
  avg(latency_ms)::double precision AS avg_response_time_ms`;

export const checkBucketColumns = `to_char(series.bucket_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS bucket_start,
  coalesce(c.total_checks, '0') AS total_checks,
  coalesce(c.successful_checks, '0') AS successful_checks,
  coalesce(c.failed_checks, '0') AS failed_checks,
  c.uptime_percentage, c.avg_response_time_ms`;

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
