import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "react-router";
import type { User } from "../api/client";
import { count, localDateKey } from "../dashboard/format";
import { IncidentFilters, initialIncidentFilters, incidentStatuses } from "../features/incidents/IncidentFilters";
import { IncidentTable } from "../features/incidents/IncidentTable";
import { useIncidents } from "../features/incidents/useIncidents";
import { monitorError, useMonitorInventory } from "../features/monitors/useMonitors";
import { Button, EmptyState, ErrorState, Skeleton } from "../ui";

export function IncidentsPage() {
  const { id } = useOutletContext<User>();
  const [tab, setTab] = useState<typeof incidentStatuses[number]>("All");
  const [filters, setFilters] = useState(initialIncidentFilters);
  const overview = useIncidents(id, tab === "All" ? "all" : tab === "Open" ? "open" : "closed");
  const incidents = overview.data?.recent_incidents ?? [];
  const inventory = useMonitorInventory(id, incidents.length > 0);
  const invalidDates = Boolean(filters.from && filters.through && filters.from > filters.through);
  const filtered = incidents.filter(incident => {
    const day = localDateKey(incident.detected_at);
    return (tab === "All" || incident.status === tab.toUpperCase()) &&
      (!filters.monitor || filters.monitor === incident.monitor_id) &&
      (!filters.from || day >= filters.from) && (!filters.through || day <= filters.through);
  });
  const open = overview.data?.incident_summary.open_incidents;

  function refresh() {
    void overview.refetch({ cancelRefetch: false });
    if (incidents.length > 0) void inventory.refetch({ cancelRefetch: false });
  }

  function clearFilters() {
    setTab("All");
    setFilters(initialIncidentFilters);
  }

  return (
    <>
      <div className="dashboard-heading analytics-heading">
        <div><h1>Incidents</h1><p>Review failures and recovery history.</p></div>
        <div className="dashboard-actions">
          <div className="dashboard-ranges" role="group" aria-label="Incident status">
            {incidentStatuses.map(status => (
              <button type="button" key={status} aria-pressed={tab === status} onClick={() => setTab(status)}>{status}</button>
            ))}
          </div>
          <button type="button" className="workspace-icon" aria-label="Refresh incidents" title="Refresh incidents"
            onClick={refresh} disabled={overview.isFetching}><RefreshCw size={16} aria-hidden /></button>
        </div>
      </div>
      <IncidentFilters incidents={incidents} filters={filters} onChange={setFilters} />
      <div className="incident-list-meta">
        <p>Showing up to five recent incidents · Local time</p>
        {open !== undefined && <span className={open > 0 ? "text-down" : undefined}>{count(open)} open now</span>}
      </div>
      <p className="sr-only" role="status">{overview.data && overview.isFetching ? "Refreshing incidents…" : ""}</p>
      {invalidDates && <p role="alert" className="incident-filter-error text-down">Choose an end date on or after the start date.</p>}
      <section className="dashboard-panel" aria-label="Incident history">
        {overview.isPending && (
          <div className="incident-loading" role="status">
            <span className="sr-only">Loading incidents…</span>
            <Skeleton /><Skeleton /><Skeleton />
          </div>
        )}
        {overview.error && <ErrorState title={overview.data ? "Couldn’t refresh incidents" : "Couldn’t load incidents"}
          description={overview.data ? "Showing the last available incidents." : monitorError(overview.error, "Try loading incidents again.")}
          action={<Button size="small" disabled={overview.isFetching} onClick={refresh}>Try again</Button>} />}
        {overview.data && !invalidDates && (filtered.length > 0
          ? <IncidentTable incidents={filtered} monitors={inventory.data ?? []} />
          : incidents.length > 0
            ? <EmptyState title="No matching incidents" action={<Button size="small" onClick={clearFilters}>Clear filters</Button>} />
            : <EmptyState title="No recent incidents" description="Incidents appear here when Argus detects a failure." />)}
      </section>
    </>
  );
}
