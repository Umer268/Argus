import type { DashboardIncident } from "../../api/dashboard";
import { Input, Select } from "../../ui";

export const incidentStatuses = ["All", "Open", "Closed"] as const;

export interface IncidentFiltersValue {
  monitor: string;
  from: string;
  through: string;
}

export const initialIncidentFilters: IncidentFiltersValue = { monitor: "", from: "", through: "" };

export function IncidentFilters({ incidents, filters, onChange }: {
  incidents: DashboardIncident[];
  filters: IncidentFiltersValue;
  onChange: (filters: IncidentFiltersValue) => void;
}) {
  const options = new Map(incidents.map(incident => [incident.monitor_id, incident.monitor_name]));
  if (filters.monitor && !options.has(filters.monitor)) options.set(filters.monitor, "Previously selected monitor");

  return (
    <div className="incident-filters">
      <Select label="Monitor" value={filters.monitor} onChange={event => onChange({ ...filters, monitor: event.target.value })}>
        <option value="">All monitors</option>
        {[...options].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </Select>
      <Input label="Detected from (local date)" type="date" value={filters.from}
        onChange={event => onChange({ ...filters, from: event.target.value })} />
      <Input label="Detected through (local date)" type="date" value={filters.through}
        onChange={event => onChange({ ...filters, through: event.target.value })} />
    </div>
  );
}
