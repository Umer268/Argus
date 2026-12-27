import { Link } from "react-router";
import type { DashboardIncident } from "../../api/dashboard";
import type { Monitor } from "../../api/monitors";
import { fullDateTime } from "../../dashboard/format";
import { monitorsPath } from "../monitors/useMonitors";
import { failureLabels, incidentDuration, resolutionLabel, useIncidentClock } from "./incidentPresentation";
import { IncidentStatusBadge } from "./IncidentStatusBadge";

function Duration({ incident }: { incident: DashboardIncident }) {
  const now = useIncidentClock(incident.status === "OPEN");
  return <span>{incidentDuration(incident, now)}</span>;
}

export function IncidentSummary({ incident, monitor }: { incident: DashboardIncident; monitor?: Monitor }) {
  return (
    <section className="dashboard-panel analytics-configuration" aria-label="Incident details">
      <h2>Incident details</h2>
      <dl>
        <div><dt>Status</dt><dd><IncidentStatusBadge incident={incident} /></dd></div>
        <div><dt>Monitor</dt><dd>{incident.monitor_name}</dd></div>
        <div><dt>Failure at detection</dt><dd>{failureLabels[incident.failure_reason]}</dd></div>
        <div><dt>First observed failure</dt><dd><time dateTime={incident.started_at}>{fullDateTime(incident.started_at)}</time></dd></div>
        <div><dt>Detected</dt><dd><time dateTime={incident.detected_at}>{fullDateTime(incident.detected_at)}</time></dd></div>
        <div><dt>Resolved</dt><dd>{incident.resolved_at
          ? <time dateTime={incident.resolved_at}>{fullDateTime(incident.resolved_at)}</time> : "—"}</dd></div>
        <div><dt>Duration since first failure</dt><dd><Duration incident={incident} /></dd></div>
        <div><dt>Resolution reason</dt><dd>{resolutionLabel(incident)}</dd></div>
      </dl>
      {monitor ? (
        <>
          <p className="incident-endpoint"><span>Current endpoint</span>{monitor.url}</p>
          <div className="analytics-config-actions"><Link className="btn secondary small"
            to={`${monitorsPath}/${encodeURIComponent(monitor.id)}`}>View monitor</Link></div>
        </>
      ) : <p className="incident-endpoint">Monitor details are unavailable.</p>}
    </section>
  );
}
