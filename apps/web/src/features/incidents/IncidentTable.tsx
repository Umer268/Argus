import { ChevronRight, TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import type { DashboardIncident } from "../../api/dashboard";
import type { Monitor } from "../../api/monitors";
import { fullDateTime } from "../../dashboard/format";
import { IncidentStatusBadge } from "./IncidentStatusBadge";
import { failureLabels, incidentDuration, incidentPath, resolutionLabel, useIncidentClock } from "./incidentPresentation";

export function IncidentTable({ incidents, monitors }: { incidents: DashboardIncident[]; monitors: Monitor[] }) {
  const now = useIncidentClock(incidents.some(incident => incident.status === "OPEN"));
  const endpoints = new Map(monitors.map(monitor => [monitor.id, monitor.url]));

  return (
    <ul className="incident-list" aria-label="Recent incidents">
      {incidents.map(incident => {
        const endpoint = endpoints.get(incident.monitor_id);
        const times = [
          ["First failure", incident.started_at], ["Detected", incident.detected_at], ["Resolved", incident.resolved_at],
        ] as const;
        return (
          <li key={incident.id}>
            <Link className="incident-row" to={incidentPath(incident.id)}>
              <TriangleAlert size={17} strokeWidth={1.7} aria-hidden
                className={incident.status === "OPEN" ? "text-down" : "text-muted"} />
              <div className="incident-row-monitor">
                <strong>{incident.monitor_name}</strong>
                {endpoint && <span className="dashboard-subline" title={endpoint}>{endpoint}</span>}
                <span className="dashboard-subline">{failureLabels[incident.failure_reason]}</span>
              </div>
              <dl className="incident-row-times">
                {times.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value ? <time dateTime={value}>{fullDateTime(value)}</time> : "—"}</dd>
                  </div>
                ))}
              </dl>
              <div className="incident-row-outcome">
                <IncidentStatusBadge incident={incident} />
                <span className="dashboard-subline">{incidentDuration(incident, now)}</span>
                {incident.status === "CLOSED" && incident.resolution_reason !== "RECOVERED" &&
                  <span className="dashboard-subline">{resolutionLabel(incident)}</span>}
              </div>
              <ChevronRight size={15} aria-hidden className="incident-row-chevron text-muted" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
