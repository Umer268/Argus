import { ChevronRight, Mail } from "lucide-react";
import type { NotificationRecord } from "../../api/notifications";
import { fullDateTime } from "../../dashboard/format";
import { NotificationStatusBadge } from "./NotificationStatusBadge";
import { notificationChannelLabels, notificationEventLabels, notificationReasonLabels } from "./notificationPresentation";

export function NotificationTable({ items, onOpen }: {
  items: NotificationRecord[];
  onOpen: (item: NotificationRecord) => void;
}) {
  return (
    <ul className="notification-list" aria-label="Notification history">
      {items.map(item => {
        const sent = item.status === "SENT" ? item.sent_at : undefined;
        const processed = sent ?? item.completed_at;
        return (
          <li key={item.id}>
            <button type="button" className="notification-row" aria-haspopup="dialog" onClick={() => onOpen(item)}>
              <Mail size={17} strokeWidth={1.7} aria-hidden className="text-muted" />
              <span className="notification-row-name">
                <strong>{notificationEventLabels[item.event_type]}</strong>
                <span className="dashboard-subline">{item.monitor_name} · {notificationChannelLabels[item.channel]}</span>
                <span className="dashboard-subline" title={item.incident_id}>Incident {item.incident_id.slice(0, 8)}</span>
                {item.failure_reason && <span className="dashboard-subline">{notificationReasonLabels[item.failure_reason]}</span>}
              </span>
              <span className="notification-row-times">
                <span><span className="dashboard-subline">Created</span><time dateTime={item.created_at}>{fullDateTime(item.created_at)}</time></span>
                {processed && <span><span className="dashboard-subline">{sent ? "Accepted" : "Processed"}</span>
                  <time dateTime={processed}>{fullDateTime(processed)}</time></span>}
              </span>
              <span className="notification-row-status">
                <NotificationStatusBadge status={item.status} />
                <span className="dashboard-subline">{item.attempts} {item.attempts === 1 ? "attempt" : "attempts"}</span>
              </span>
              <ChevronRight size={15} aria-hidden className="notification-row-chevron text-muted" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
