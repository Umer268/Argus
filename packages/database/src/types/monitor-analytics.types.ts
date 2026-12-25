export interface MonitorAnalyticsCounts {
  total_checks: number;
  successful_checks: number;
  failed_checks: number;
}

export interface MonitorAnalyticsSummary extends MonitorAnalyticsCounts {
  uptime_percentage: number | null;
  avg_response_time_ms: number | null;
  min_response_time_ms: number | null;
  max_response_time_ms: number | null;
  p50_response_time_ms: number | null;
  p95_response_time_ms: number | null;
  p99_response_time_ms: number | null;
  latency_sample_count: number;
}

export interface MonitorAnalyticsBucket extends MonitorAnalyticsCounts {
  bucket_start: string;
  uptime_percentage: number | null;
  avg_response_time_ms: number | null;
  p95_response_time_ms: number | null;
}

export interface MonitorStatusCodeCount {
  status_code: number | null;
  count: number;
}

export interface MonitorAnalytics {
  monitor_id: string;
  summary: MonitorAnalyticsSummary;
  status_code_distribution: MonitorStatusCodeCount[];
  time_series: MonitorAnalyticsBucket[];
}
