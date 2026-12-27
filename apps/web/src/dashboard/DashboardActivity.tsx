import { ChevronRight, TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import type { AttentionMonitor, DashboardIncident } from "../api/dashboard";
import { IncidentStatusBadge } from "../features/incidents/IncidentStatusBadge";
import { failureLabels, incidentPath, incidentStatus, incidentsPath, resolutionLabel } from "../features/incidents/incidentPresentation";
import { StatusIndicator } from "../ui";
import { dateTime } from "./format";

export function DashboardActivity({ incidents, attention }: {
  incidents: DashboardIncident[];
  attention: AttentionMonitor[];
}) {
  return (
    <div className="dashboard-activity">
      <section className="dashboard-panel" aria-labelledby="recent-incidents">
        <header className="dashboard-panel-head">
          <h2 id="recent-incidents">Recent incidents</h2>
          <Link to={incidentsPath}>View incidents</Link>
        </header>
        {incidents.length === 0 ? (
          <p className="dashboard-blank">No recent incidents.</p>
        ) : (
          <ul>
            {incidents.map(incident => {
              const open = incident.status === "OPEN";
              const reason = incidentStatus(incident) === "Closed" && incident.resolution_reason
                ? resolutionLabel(incident)
                : failureLabels[incident.failure_reason];
              const when = incident.resolved_at ?? incident.detected_at;
              return (
                <li key={incident.id}>
                  <Link className="dashboard-event" to={incidentPath(incident.id)}>
                    <TriangleAlert size={17} aria-hidden className={open ? "text-down" : "text-muted"} />
                    <span className="dashboard-event-name">
                      <strong>{incident.monitor_name}</strong>
                      <span className="dashboard-subline">{reason}</span>
                    </span>
                    <span className="dashboard-event-meta">
                      <IncidentStatusBadge incident={incident} />
                      <time dateTime={when} className="dashboard-subline">{dateTime(when)}</time>
                    </span>
                    <ChevronRight size={15} aria-hidden className="text-muted" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="dashboard-panel" aria-labelledby="attention-monitors">
        <header className="dashboard-panel-head">
          <h2 id="attention-monitors">Monitors requiring attention</h2>
        </header>
        {attention.length === 0 ? (
          <p className="dashboard-blank">No monitors require attention.</p>
        ) : (
          <ul>
            {attention.map(monitor => (
              <li key={monitor.monitor_id}>
                <Link className="dashboard-event" to={`/app/monitors/${monitor.monitor_id}`}>
                  <span className="dashboard-event-name">
                    <strong>{monitor.monitor_name}</strong>
                    <span className="dashboard-subline">
                      {monitor.last_checked_at
                        ? <time dateTime={monitor.last_checked_at}>Checked {dateTime(monitor.last_checked_at)}</time>
                        : "No check recorded"}
                    </span>
                  </span>
                  <StatusIndicator status={monitor.status} />
                  <ChevronRight size={15} aria-hidden className="text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
