export type MonitorCheckErrorType =
  | "TIMEOUT"
  | "DNS_ERROR"
  | "CONNECTION_ERROR"
  | "TLS_ERROR"
  | "UNEXPECTED_STATUS"
  | "RESPONSE_TOO_LARGE"
  | "NETWORK_ERROR";

export interface MonitorCheck {
  /** PostgreSQL BIGINT represented as a decimal string. */
  id: string;
  monitor_id: string;
  outbox_event_id: string;
  config_version: number;
  worker_id: string;
  /** UTC ISO 8601 timestamp with PostgreSQL microsecond precision. */
  scheduled_at: string;
  started_at: Date;
  completed_at: Date;
  response_time_ms: number | null;
  status_code: number | null;
  /** PostgreSQL BIGINT represented as a decimal string. */
  response_size_bytes: string | null;
  is_success: boolean;
  error_type: MonitorCheckErrorType | null;
  error_message: string | null;
}

export interface CreateMonitorCheckInput {
  monitor_id: string;
  outbox_event_id: string;
  config_version: number;
  worker_id: string;
  /** Pass the original scheduled timestamp string to retain sub-millisecond precision. */
  scheduled_at: string | Date;
  started_at: Date;
  completed_at: Date;
  response_time_ms?: number | null;
  status_code?: number | null;
  /** Number inputs must be safe integers. Use a string or bigint for larger values. */
  response_size_bytes?: string | bigint | number | null;
  is_success: boolean;
  /** The repository derives the stored safe description from this category. */
  error_type?: MonitorCheckErrorType | null;
}

export type InsertMonitorCheckResult =
  | { status: "inserted"; check: MonitorCheck }
  | { status: "already_exists"; check: MonitorCheck };
