export type MonitorStatus = "UNKNOWN" | "UP" | "SUSPECT" | "DOWN";
export type HttpMethod = "GET" | "HEAD";

export interface Monitor {
  id: string;
  user_id: string;
  name: string;
  url: string;
  method: HttpMethod;
  interval_seconds: number;
  timeout_ms: number;
  expected_status: number;
  failure_threshold: number;
  recovery_threshold: number;
  is_active: boolean;
  next_check_at: Date;
  config_version: number;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface MonitorState {
  monitor_id: string;
  status: MonitorStatus;
  consecutive_failures: number;
  consecutive_successes: number;
  failure_streak_started_at: Date | null;
  last_response_time_ms: number | null;
  last_status_code: number | null;
  last_processed_at: Date | null;
  last_checked_at: Date | null;
  updated_at: Date;
}

export interface MonitorWithState extends Monitor {
  state: MonitorState | null;
}

export interface CreateMonitorInput {
  name: string;
  url: string;
  method?: HttpMethod;
  interval_seconds?: number;
  timeout_ms?: number;
  expected_status?: number;
  failure_threshold?: number;
  recovery_threshold?: number;
  is_active?: boolean;
}

export type UpdateMonitorInput = Partial<Omit<CreateMonitorInput, "is_active">>;

export interface MonitorListOptions {
  limit?: number;
  offset?: number;
}
