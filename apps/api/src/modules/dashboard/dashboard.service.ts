import { readDashboardOverview } from "@argus/database";
import {
  analyticsBucketSeconds, analyticsRangeSeconds, defaultAnalyticsBuckets,
} from "../monitor-analytics/monitor-analytics.schemas.js";
import type { DashboardOverviewQuery } from "./dashboard.schemas.js";

export async function getDashboardOverview(
  db: Parameters<typeof readDashboardOverview>[0],
  userId: string,
  { range }: DashboardOverviewQuery,
) {
  const to = new Date();
  const from = new Date(to.getTime() - analyticsRangeSeconds[range] * 1_000);
  const bucket = defaultAnalyticsBuckets[range];
  const bucketSeconds = analyticsBucketSeconds[bucket];
  const { bucket_seconds, ...overview } = await readDashboardOverview(db, userId, { from, to, bucketSeconds });
  return { range, bucket: bucket_seconds === bucketSeconds ? bucket : "1d", ...overview };
}
