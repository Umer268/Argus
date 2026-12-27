import { ChevronLeft } from "lucide-react";
import { Link, useOutletContext, useParams } from "react-router";
import type { User } from "../api/client";
import type { DashboardIncident } from "../api/dashboard";
import { IncidentNotifications, IncidentTimeline } from "../features/incidents/IncidentTimeline";
import { IncidentSummary } from "../features/incidents/IncidentSummary";
import { IncidentStatusBadge } from "../features/incidents/IncidentStatusBadge";
import { incidentsPath } from "../features/incidents/incidentPresentation";
import { useIncident } from "../features/incidents/useIncidents";
import { useIncidentNotifications } from "../features/incidents/useIncidentNotifications";
import { CheckHistoryTable } from "../features/monitors/CheckHistoryTable";
import { useMonitorConfig } from "../features/monitors/useMonitors";
import { Button, ErrorState, Skeleton } from "../ui";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function BackToIncidents() {
  return <Link to={incidentsPath} className="btn secondary small"><ChevronLeft size={15} aria-hidden /> All incidents</Link>;
}

function IncidentRecord({ userId, incident, cutoff, notifications }: {
  userId: string;
  incident: DashboardIncident;
  cutoff?: string | null;
  notifications: ReturnType<typeof useIncidentNotifications>;
}) {
  const monitor = useMonitorConfig(userId, incident.monitor_id);

  return (
    <>
      <div className="dashboard-heading analytics-heading">
        <div className="analytics-heading-copy">
          <h1>{incident.monitor_name}</h1>
          <p className="incident-identifier"><IncidentStatusBadge incident={incident} /> <span>{incident.id}</span></p>
        </div>
        <BackToIncidents />
      </div>
      <div className="analytics-split">
        <IncidentTimeline incident={incident} notifications={notifications.data ?? []} />
        <IncidentSummary incident={incident} monitor={monitor.isError ? undefined : monitor.data} />
      </div>
      <IncidentNotifications notifications={notifications.data ?? []} pending={notifications.isPending}
        error={notifications.error} retry={() => void notifications.refetch()} />
      <CheckHistoryTable userId={userId} monitorId={incident.monitor_id} title="Related checks" range="24h" cutoff={cutoff}
        window={{ from: incident.started_at, to: incident.resolved_at }} />
    </>
  );
}

function IncidentDetails({ id }: { id: string }) {
  const { id: userId } = useOutletContext<User>();
  const overview = useIncident(userId, id);
  const incident = overview.data?.incident;
  const lookupRelated = !incident && overview.isSuccess && uuid.test(id);
  const notifications = useIncidentNotifications(userId, id, incident, Boolean(incident) || lookupRelated);

  if (overview.isPending || (lookupRelated && notifications.isPending)) {
    return <div className="dashboard-panel incident-loading" role="status">
      <span className="sr-only">Loading incident…</span><Skeleton /><Skeleton /><Skeleton />
    </div>;
  }
  if (incident) {
    return (
      <>
        <p role="status" className="sr-only">{overview.isFetching ? "Refreshing incident…" : ""}</p>
        {overview.isError && <p role="alert" className="analytics-note analytics-load-warning">
          Couldn’t refresh the incident. Showing the last available record.
        </p>}
        <IncidentRecord userId={userId} incident={incident} cutoff={overview.data?.cutoff} notifications={notifications} />
      </>
    );
  }
  if (overview.isError) {
    return <ErrorState title="Couldn’t load incident"
      action={<div className="flex flex-wrap justify-center gap-2">
        <BackToIncidents /><Button size="small" onClick={() => void overview.refetch()}>Try again</Button>
      </div>} />;
  }
  if (notifications.data?.length || notifications.isError) {
    return (
      <>
        <div className="dashboard-heading analytics-heading">
          <div className="analytics-heading-copy">
            <h1>Incident record unavailable</h1>
            <p>{notifications.data?.[0]?.monitor_name ?? id}</p>
            <p>Only recent dashboard incident records include failure and resolution details.</p>
          </div>
          <BackToIncidents />
        </div>
        <IncidentNotifications notifications={notifications.data ?? []} pending={false}
          error={notifications.error} retry={() => void notifications.refetch()} />
      </>
    );
  }
  return <ErrorState title="Incident unavailable"
    description="Open an incident from your recent history to see its available details."
    action={<BackToIncidents />} />;
}

export function IncidentDetailsPage() {
  const { incidentId } = useParams<"incidentId">();
  return incidentId && <IncidentDetails key={incidentId} id={incidentId} />;
}
