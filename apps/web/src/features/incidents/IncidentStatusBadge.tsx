import type { DashboardIncident } from "../../api/dashboard";
import { incidentStatus } from "./incidentPresentation";

export function IncidentStatusBadge({ incident }: { incident: DashboardIncident }) {
  const status = incidentStatus(incident);
  return <span className="incident-status" data-incident-status={status.toLowerCase()}>{status}</span>;
}
