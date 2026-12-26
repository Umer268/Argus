import type { IncidentResolutionReason } from "./incident.types.js";
import type { AnalyticsCoverage, MonitorAnalyticsBucket, MonitorAnalyticsCounts } from "./monitor-analytics.types.js";
import type { MonitorCheckErrorType } from "./monitor-check.types.js";
import type { MonitorStatus } from "./monitor.types.js";

export interface DashboardMonitorSummary {
  total_monitors: number;
  active_monitors: number;
  paused_monitors: number;
  up_monitors: number;
  down_monitors: number;
  suspect_monitors: number;
  unknown_monitors: number;
}

export interface DashboardCheckSummary extends MonitorAnalyticsCounts {
  uptime_percentage: number | null;
  avg_response_time_ms: number | null;
  p95_response_time_ms: number | null;
  latency_sample_count: number;
}

export interface DashboardIncidentSummary {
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
  failure_reason: MonitorCheckErrorType | "UNKNOWN";
  resolution_reason: IncidentResolutionReason | null;
}

export interface DashboardAttentionMonitor {
  monitor_id: string;
  monitor_name: string;
  status: Exclude<MonitorStatus, "UP">;
  last_checked_at: string | null;
  last_response_time_ms: number | null;
  last_status_code: number | null;
}

export type DashboardTimeBucket = Omit<MonitorAnalyticsBucket, "p95_response_time_ms">;

export interface DashboardOverview extends AnalyticsCoverage {
  monitor_summary: DashboardMonitorSummary;
  check_summary: DashboardCheckSummary;
  incident_summary: DashboardIncidentSummary;
  recent_incidents: DashboardIncident[];
  monitors_requiring_attention: DashboardAttentionMonitor[];
  time_series: DashboardTimeBucket[];
}
