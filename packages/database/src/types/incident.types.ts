export type IncidentResolutionReason = "RECOVERED" | "CONFIGURATION_CHANGED" | "MONITOR_RESUMED" | "MONITOR_DELETED";

export interface Incident {
  id: string;
  monitor_id: string;
  config_version: number;
  started_at: Date;
  detected_at: Date;
  resolved_at: Date | null;
  failure_reason: string;
  resolution_reason: IncidentResolutionReason | null;
  created_at: Date;
}

export interface CreateIncidentInput {
  monitor_id: string;
  config_version: number;
  started_at: Date | string;
  failure_reason: string;
}

export type CreateIncidentResult = { status: "created"; incident: Incident } | { status: "conflict" };
