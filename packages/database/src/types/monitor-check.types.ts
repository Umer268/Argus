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

export type MonitorCheckHistoryItem = Pick<
  MonitorCheck,
  "id" | "monitor_id" | "scheduled_at" | "response_time_ms" | "status_code" | "response_size_bytes"
  | "is_success" | "error_type" | "error_message"
> & {
  monitor_name: string;
  started_at: string;
  completed_at: string;
};

export interface MonitorCheckHistoryOptions {
  monitor_id?: string;
  from: string;
  to: string;
  is_success?: boolean;
  status_code?: number;
  error_type?: MonitorCheckErrorType;
  limit: number;
  before?: Pick<MonitorCheckHistoryItem, "scheduled_at" | "id">;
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
