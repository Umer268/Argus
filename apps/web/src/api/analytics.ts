import type { AuthenticatedRequest } from "./client";
import type { CheckSummary, DashboardBucket } from "./dashboard";
import { monitorPath } from "./monitors";

export const monitorRanges = ["1h", "24h", "7d", "30d"] as const;
export type AnalyticsRange = typeof monitorRanges[number];
export type AnalyticsBucket = "1m" | "5m" | "15m" | "30m" | "1h" | "6h" | "12h" | "1d";

export interface MonitorAnalyticsSummary extends CheckSummary {
  min_response_time_ms: number | null;
  max_response_time_ms: number | null;
  p50_response_time_ms: number | null;
  p95_response_time_ms: number | null;
  p99_response_time_ms: number | null;
  latency_sample_count: number;
}

export interface MonitorAnalyticsBucket extends DashboardBucket {
  p95_response_time_ms: number | null;
}

export interface StatusCodeCount {
  status_code: number | null;
  count: number;
}

export interface MonitorAnalytics {
  monitor_id: string;
  range: AnalyticsRange;
  bucket: AnalyticsBucket;
  from: string;
  to: string;
  raw_available_from: string | null;
  summary: MonitorAnalyticsSummary;
  status_code_distribution: StatusCodeCount[] | null;
  time_series: MonitorAnalyticsBucket[];
}

export const monitorAnalyticsKey = (userId: string, monitorId: string) =>
  ["monitor-analytics", userId, monitorId] as const;

export function getMonitorAnalytics(request: AuthenticatedRequest, id: string, range: AnalyticsRange, signal: AbortSignal) {
  // The API chooses the default bucket for this range and returns the effective bucket after retention alignment.
  return request<MonitorAnalytics>(`${monitorPath(id)}/analytics?range=${range}`, { signal });
}
