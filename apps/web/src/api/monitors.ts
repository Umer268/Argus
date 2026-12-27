import type { AuthenticatedRequest } from "./client";

export type MonitorStatus = "UP" | "DOWN" | "SUSPECT" | "UNKNOWN";
export const monitorMethods = ["GET", "HEAD"] as const;

export interface MonitorConfig {
  name: string;
  url: string;
  method: typeof monitorMethods[number];
  interval_seconds: number;
  timeout_ms: number;
  expected_status: number;
  failure_threshold: number;
  recovery_threshold: number;
}

export interface MonitorObservation {
  last_checked_at: string | null;
  last_response_time_ms: number | null;
  last_status_code: number | null;
}

export interface MonitorState extends MonitorObservation {
  monitor_id: string;
  status: MonitorStatus;
  consecutive_failures: number;
  consecutive_successes: number;
  last_processed_at: string | null;
  updated_at: string;
}

export interface Monitor extends MonitorConfig {
  id: string;
  user_id: string;
  is_active: boolean;
  next_check_at: string;
  created_at: string;
  updated_at: string;
  state: MonitorState | null;
}

export interface MonitorPage {
  items: Monitor[];
  limit: number;
  offset: number;
}

export function listMonitors(request: AuthenticatedRequest, limit: number, offset: number, signal: AbortSignal) {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return request<MonitorPage>(`/monitors?${query}`, { signal });
}

export const monitorPath = (id: string) => `/monitors/${encodeURIComponent(id)}` as const;

export function getMonitor(request: AuthenticatedRequest, id: string, signal: AbortSignal) {
  return request<Monitor>(monitorPath(id), { signal });
}

export function createMonitor(request: AuthenticatedRequest, body: MonitorConfig) {
  return request<Monitor>("/monitors", { method: "POST", body });
}

export function updateMonitor(request: AuthenticatedRequest, id: string, body: Partial<MonitorConfig>) {
  return request<Monitor>(monitorPath(id), { method: "PATCH", body });
}

export function changeMonitorActivation(request: AuthenticatedRequest, id: string, action: "pause" | "resume") {
  return request<Monitor>(`${monitorPath(id)}/${action}`, { method: "POST", body: {} });
}

export function deleteMonitor(request: AuthenticatedRequest, id: string) {
  return request<void>(monitorPath(id), { method: "DELETE" });
}
