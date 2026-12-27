import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { ApiError } from "../../api/client";
import { isNotificationUuid, type NotificationDetails } from "../../api/notifications";
import { fullDateTime } from "../../dashboard/format";
import { Button, Dialog, ErrorState, Skeleton } from "../../ui";
import { incidentPath } from "../incidents/incidentPresentation";
import { NotificationStatusBadge } from "./NotificationStatusBadge";
import { notificationChannelLabels, notificationEventLabels, notificationReasonLabels } from "./notificationPresentation";
import { useNotification } from "./useNotifications";

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{fullDateTime(value)}</time>;
}

function DeliveryMetadata({ item }: { item: NotificationDetails }) {
  return (
    <>
      <dl className="notification-details">
        <div><dt>Event</dt><dd>{notificationEventLabels[item.event_type]}</dd></div>
        <div><dt>Monitor</dt><dd>{item.monitor_name}</dd></div>
        <div><dt>Incident ID</dt><dd className="notification-identifier">{item.incident_id}</dd></div>
        <div><dt>Channel</dt><dd>{notificationChannelLabels[item.channel]}</dd></div>
        <div><dt>Delivery status</dt><dd><NotificationStatusBadge status={item.status} /></dd></div>
        <div><dt>Attempts</dt><dd>{item.attempts}</dd></div>
        <div><dt>Created</dt><dd><Timestamp value={item.created_at} /></dd></div>
        {item.status === "SENT" && item.sent_at && <div><dt>Provider accepted</dt><dd><Timestamp value={item.sent_at} /></dd></div>}
        {item.completed_at && <div><dt>Processing completed</dt><dd><Timestamp value={item.completed_at} /></dd></div>}
        {item.failure_reason && <div><dt>Delivery note</dt><dd>{notificationReasonLabels[item.failure_reason]}</dd></div>}
        <div><dt>Notification ID</dt><dd className="notification-identifier">{item.id}</dd></div>
      </dl>
      {(item.delivery_uncertain || item.status === "UNKNOWN") && (
        <p className="analytics-note notification-detail-note">Provider acceptance could not be confirmed.</p>
      )}
      {isNotificationUuid(item.incident_id) && <div className="notification-dialog-actions">
        <Link to={incidentPath(item.incident_id)} className="btn secondary small">View incident <ChevronRight size={15} aria-hidden /></Link>
      </div>}
    </>
  );
}

export function NotificationDetailsDialog({ userId, id, onClose }: { userId: string; id: string; onClose: () => void }) {
  const query = useNotification(userId, id);
  const unavailable = !isNotificationUuid(id) || query.error instanceof ApiError && [400, 403, 404].includes(query.error.status);

  return (
    <Dialog open title="Notification details" className="notification-dialog" onClose={onClose}>
      {unavailable ? (
        <ErrorState title="Notification unavailable" description="This notification could not be found in your workspace." />
      ) : <>
        {query.isPending && <div className="notification-loading" role="status">
          <span className="sr-only">Loading notification details…</span><Skeleton /><Skeleton /><Skeleton />
        </div>}
        {query.error && <ErrorState title={query.data ? "Couldn’t refresh notification" : "Couldn’t load notification"}
          description={query.data ? "Showing the last available delivery details." : "Try loading the notification again."}
          action={<Button size="small" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>} />}
        {query.data && <>
          <p role="status" className="sr-only">{query.isFetching ? "Refreshing notification details…" : ""}</p>
          <DeliveryMetadata item={query.data} />
        </>}
      </>}
    </Dialog>
  );
}
