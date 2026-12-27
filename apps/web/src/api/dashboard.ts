import type { AuthenticatedRequest } from "./client";
import type { MonitorObservation, MonitorStatus } from "./monitors";

export const dashboardRanges = ["1h", "24h", "7d", "30d"] as const;
export type DashboardRange = typeof dashboardRanges[number];
export const dashboardKey = (userId: string) => ["dashboard", userId] as const;

interface DashboardMonitorSummary {
  total_monitors: number;
  active_monitors: number;
  paused_monitors: number;
  up_monitors: number;
  down_monitors: number;
  suspect_monitors: number;
  unknown_monitors: number;
}

export interface CheckSummary {
  total_checks: number;
  successful_checks: number;
  failed_checks: number;
  uptime_percentage: number | null;
  avg_response_time_ms: number | null;
}

interface DashboardCheckSummary extends CheckSummary {
  p95_response_time_ms: number | null;
  latency_sample_count: number;
}

interface DashboardIncidentSummary {
  open_incidents: number;
  opened_incidents: number;
  recovered_incidents: number;
}

export interface DashboardIncident {
  id: string;
  monitor_id: string;
  monitor_name: string;
  started_at: string;
  detected_at: string;
  resolved_at: string | null;
  status: "OPEN" | "CLOSED";
  failure_reason: "TIMEOUT" | "DNS_ERROR" | "CONNECTION_ERROR" | "TLS_ERROR"
    | "UNEXPECTED_STATUS" | "RESPONSE_TOO_LARGE" | "NETWORK_ERROR" | "UNKNOWN";
  resolution_reason: "RECOVERED" | "CONFIGURATION_CHANGED" | "MONITOR_RESUMED" | "MONITOR_DELETED" | null;
}

export interface AttentionMonitor extends MonitorObservation {
  monitor_id: string;
  monitor_name: string;
  status: Exclude<MonitorStatus, "UP">;
}

export interface DashboardBucket extends CheckSummary {
  bucket_start: string;
}

export interface DashboardOverview {
  range: DashboardRange;
  bucket: "5m" | "1h" | "1d";
  from: string;
  to: string;
  raw_available_from: string | null;
  monitor_summary: DashboardMonitorSummary;
  check_summary: DashboardCheckSummary;
  incident_summary: DashboardIncidentSummary;
  recent_incidents: DashboardIncident[];
  monitors_requiring_attention: AttentionMonitor[];
  time_series: DashboardBucket[];
}

export function getDashboardOverview(request: AuthenticatedRequest, range: DashboardRange, signal: AbortSignal) {
  return request<DashboardOverview>(`/dashboard/overview?range=${range}`, { signal });
}
