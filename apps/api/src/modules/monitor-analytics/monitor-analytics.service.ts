import { findMonitorAnalytics } from "@argus/database";
import { MonitorNotFoundError } from "../monitor/monitor.errors.js";
import {
  analyticsBucketSeconds, analyticsRangeSeconds, defaultAnalyticsBuckets, type MonitorAnalyticsQuery,
} from "./monitor-analytics.schemas.js";

export async function getMonitorAnalytics(
  db: Parameters<typeof findMonitorAnalytics>[0],
  userId: string,
  monitorId: string,
  { range, bucket = defaultAnalyticsBuckets[range] }: MonitorAnalyticsQuery,
) {
  const to = new Date();
  const from = new Date(to.getTime() - analyticsRangeSeconds[range] * 1_000);
  const bucketSeconds = analyticsBucketSeconds[bucket];
  const result = await findMonitorAnalytics(db, userId, monitorId, { from, to, bucketSeconds });
  if (result === null) throw new MonitorNotFoundError();
  return {
    monitor_id: result.monitor_id,
    range,
    from: result.from,
    to: result.to,
    bucket: result.bucket_seconds === bucketSeconds ? bucket : "1d",
    raw_available_from: result.raw_available_from,
    summary: result.summary,
    status_code_distribution: result.status_code_distribution,
    time_series: result.time_series,
  };
}
