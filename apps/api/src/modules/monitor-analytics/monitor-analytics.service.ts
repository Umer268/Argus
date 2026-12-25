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
  const result = await findMonitorAnalytics(db, userId, monitorId, { from, to, bucketSeconds: analyticsBucketSeconds[bucket] });
  if (result === null) throw new MonitorNotFoundError();
  return {
    monitor_id: result.monitor_id,
    range,
    from: from.toISOString(),
    to: to.toISOString(),
    bucket,
    summary: result.summary,
    status_code_distribution: result.status_code_distribution,
    time_series: result.time_series,
  };
}
