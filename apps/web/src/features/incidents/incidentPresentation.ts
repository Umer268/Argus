import { useEffect, useState } from "react";
import type { DashboardIncident } from "../../api/dashboard";

export const incidentsPath = "/app/incidents";
export const incidentPath = (id: string) => `${incidentsPath}/${encodeURIComponent(id)}`;

export const failureLabels: Record<DashboardIncident["failure_reason"], string> = {
  TIMEOUT: "Timed out",
  DNS_ERROR: "DNS error",
  CONNECTION_ERROR: "Connection error",
  TLS_ERROR: "TLS error",
  UNEXPECTED_STATUS: "Unexpected HTTP status",
  RESPONSE_TOO_LARGE: "Response too large",
  NETWORK_ERROR: "Network error",
  UNKNOWN: "Unknown failure",
};

export const resolutionLabels: Record<NonNullable<DashboardIncident["resolution_reason"]>, string> = {
  RECOVERED: "Recovered",
  CONFIGURATION_CHANGED: "Configuration changed",
  MONITOR_RESUMED: "Monitor resumed",
  MONITOR_DELETED: "Monitor deleted",
};

export function incidentStatus(incident: DashboardIncident) {
  if (incident.status === "OPEN") return "Open";
  return incident.resolution_reason === "RECOVERED" ? "Recovered" : "Closed";
}

export function resolutionLabel(incident: DashboardIncident) {
  if (incident.resolution_reason) return resolutionLabels[incident.resolution_reason];
  return incident.status === "OPEN" ? "Awaiting resolution" : "Unavailable";
}

export function incidentDuration(incident: DashboardIncident, now: number) {
  const end = incident.resolved_at ? Date.parse(incident.resolved_at) : now;
  const seconds = Math.max(0, Math.floor((end - Date.parse(incident.started_at)) / 1000));
  const units: [number, string][] = [
    [Math.floor(seconds / 86400), "d"], [Math.floor(seconds / 3600) % 24, "h"],
    [Math.floor(seconds / 60) % 60, "m"], [seconds % 60, "s"],
  ];
  return units.filter(([value, suffix]) => value > 0 || suffix === "s").map(([value, suffix]) => `${value}${suffix}`).join(" ");
}

export function useIncidentClock(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const refresh = () => setNow(Date.now());
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
