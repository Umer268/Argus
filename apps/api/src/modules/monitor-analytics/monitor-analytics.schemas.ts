import { z } from "zod";

const hourSeconds = 3_600;
const daySeconds = 24 * hourSeconds;
const maxBuckets = 720;

export const analyticsRangeSeconds = {
  "1h": hourSeconds, "24h": daySeconds, "7d": 7 * daySeconds, "30d": 30 * daySeconds,
} as const;

export const analyticsBucketSeconds = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1_800, "1h": hourSeconds,
  "6h": 6 * hourSeconds, "12h": 12 * hourSeconds, "1d": daySeconds,
} as const;

export const defaultAnalyticsBuckets = {
  "1h": "5m", "24h": "1h", "7d": "1h", "30d": "1d",
} as const satisfies Record<keyof typeof analyticsRangeSeconds, keyof typeof analyticsBucketSeconds>;

const ranges = Object.keys(analyticsRangeSeconds) as (keyof typeof analyticsRangeSeconds)[];
const buckets = Object.keys(analyticsBucketSeconds) as (keyof typeof analyticsBucketSeconds)[];

export const monitorAnalyticsQuerySchema = z.strictObject({
  range: z.enum(ranges).default("24h"),
  bucket: z.enum(buckets).optional(),
}).superRefine(({ range, bucket = defaultAnalyticsBuckets[range] }, context) => {
  if (Math.ceil(analyticsRangeSeconds[range] / analyticsBucketSeconds[bucket]) > maxBuckets) {
    context.addIssue({ code: "custom", path: ["bucket"], message: "Choose a bucket that produces at most 720 data points." });
  }
});

export type MonitorAnalyticsQuery = z.infer<typeof monitorAnalyticsQuerySchema>;
