import type { DashboardIncident } from "../../api/dashboard";
import type { IncidentNotification } from "../../api/notifications";
import { fullDateTime } from "../../dashboard/format";
import { Button, ErrorState, Skeleton } from "../../ui";
import { deliveryLabels, notificationEventLabels } from "../notifications/notificationPresentation";
import { failureLabels, resolutionLabel } from "./incidentPresentation";

function eventName(notification: IncidentNotification) {
  return `${notificationEventLabels[notification.event_type]} email`;
}

interface TimelineEvent {
  id: string;
  at: string;
  title: string;
  description?: string;
  warning?: boolean;
  notification?: boolean;
}

export function IncidentTimeline({ incident, notifications }: {
  incident: DashboardIncident;
  notifications: IncidentNotification[];
}) {
  const events: TimelineEvent[] = [
    { id: "failure", at: incident.started_at, title: "First observed failure", warning: true },
    { id: "detected", at: incident.detected_at, title: "Incident detected", description: failureLabels[incident.failure_reason], warning: true },
  ];
  if (incident.resolved_at) {
    const recovered = incident.resolution_reason === "RECOVERED";
    events.push({
      id: "resolved", at: incident.resolved_at, title: recovered ? "Monitor recovered" : "Incident closed",
      description: recovered ? undefined : resolutionLabel(incident),
    });
  }
  for (const notification of notifications) {
    const name = eventName(notification);
    events.push({ id: notification.id + "-created", at: notification.created_at, title: `${name} created`, notification: true });
    const at = notification.status === "SENT" ? notification.sent_at : notification.completed_at;
    if (at && notification.status !== "PENDING") {
      events.push({
        id: notification.id + "-completed", at, title: deliveryLabels[notification.status],
        description: name, warning: notification.status === "FAILED" || notification.status === "UNKNOWN", notification: true,
      });
    }
  }
  // The UI shows seconds. Within the same displayed second, list incident milestones
  // before notifications, whose creation timestamp can use the transaction start time.
  events.sort((a, b) => Math.floor(Date.parse(a.at) / 1000) - Math.floor(Date.parse(b.at) / 1000)
    || Number(Boolean(a.notification)) - Number(Boolean(b.notification)) || a.at.localeCompare(b.at));

  return (
    <section className="dashboard-panel" aria-label="Incident timeline">
      <header className="dashboard-panel-head"><h2>Incident timeline</h2><span className="analytics-note">Local time</span></header>
      <ol className="incident-timeline">
        {events.map(event => (
          <li key={event.id} data-warning={event.warning || undefined}>
            <strong>{event.title}</strong>
            {event.description && <p>{event.description}</p>}
            <time dateTime={event.at}>{fullDateTime(event.at)}</time>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function IncidentNotifications({ notifications, pending, error, retry }: {
  notifications: IncidentNotification[];
  pending: boolean;
  error: Error | null;
  retry: () => void;
}) {
  return (
    <section className="dashboard-panel" aria-label="Related notifications">
      <header className="dashboard-panel-head"><h2>Related notifications</h2></header>
      {pending && <div className="incident-loading" role="status">
        <span className="sr-only">Loading related notifications…</span><Skeleton />
      </div>}
      {error && <ErrorState title="Couldn’t load related notifications"
        action={<Button size="small" onClick={retry}>Try again</Button>} />}
      {!pending && !error && notifications.length === 0 && <p className="dashboard-blank">No related notifications are available.</p>}
      {notifications.length > 0 && (
        <ul className="incident-notifications">
          {notifications.map(notification => (
            <li key={notification.id}>
              <div><strong>{eventName(notification)}</strong>
                <time className="dashboard-subline" dateTime={notification.created_at}>{fullDateTime(notification.created_at)}</time>
              </div>
              <div className="incident-notification-outcome">
                <span className={notification.status === "FAILED" ? "text-down" : undefined}>{deliveryLabels[notification.status]}</span>
                <span className="dashboard-subline">{notification.attempts} {notification.attempts === 1 ? "attempt" : "attempts"}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
