export interface MonitorDailyStats {
  monitor_id: string;
  bucket_date: string;
  total_checks: string;
  successful_checks: string;
  failed_checks: string;
  latency_sample_count: string;
  total_response_time_ms: string;
  min_response_time_ms: number | null;
  max_response_time_ms: number | null;
  uptime_percentage: number;
  avg_response_time_ms: number | null;
  created_at: Date;
  updated_at: Date;
}
