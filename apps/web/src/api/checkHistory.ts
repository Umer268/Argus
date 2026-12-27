import type { AuthenticatedRequest } from "./client";
import { monitorPath } from "./monitors";

export const checkErrorLabels = {
  TIMEOUT: "Timeout",
  DNS_ERROR: "DNS error",
  CONNECTION_ERROR: "Connection error",
  TLS_ERROR: "TLS error",
  UNEXPECTED_STATUS: "Unexpected HTTP status",
  RESPONSE_TOO_LARGE: "Response too large",
  NETWORK_ERROR: "Network error",
} as const;

export type CheckErrorType = keyof typeof checkErrorLabels;

export interface CheckRecord {
  id: string;
  monitor_id: string;
  monitor_name: string;
  scheduled_at: string;
  started_at: string;
  completed_at: string;
  response_time_ms: number | null;
  status_code: number | null;
  is_success: boolean;
  error_type: CheckErrorType | null;
}

interface CheckHistoryResponse {
  items: (CheckRecord & { response_size_bytes: string | null; error_message: string | null })[];
  next_cursor: string | null;
}

export interface CheckFilters {
  monitor_id?: string;
  is_success?: "true" | "false";
  status_code?: string;
  error_type?: CheckErrorType;
  from?: string;
  to?: string;
}

export const checkHistoryKey = (userId: string) => ["check-history", userId] as const;

export async function getCheckHistory(
  request: AuthenticatedRequest, monitorId: string | undefined,
  filters: CheckFilters, cursor: string | null, signal: AbortSignal,
) {
  const params = new URLSearchParams();
  if (cursor !== null) {
    params.set("cursor", cursor);
  } else {
    for (const [name, value] of Object.entries(filters)) {
      if (value !== undefined) params.set(name, value);
    }
    params.set("limit", "20");
  }

  const path: `/${string}` = monitorId ? `${monitorPath(monitorId)}/checks` : "/checks";
  const { items, next_cursor } = await request<CheckHistoryResponse>(`${path}?${params}`, { signal });
  return {
    items: items.map(({ error_message: _message, response_size_bytes: _bytes, ...check }): CheckRecord => check),
    next_cursor,
  };
}
