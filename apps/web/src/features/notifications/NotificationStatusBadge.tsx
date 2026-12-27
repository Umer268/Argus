import type { NotificationStatus } from "../../api/notifications";
import { deliveryLabels } from "./notificationPresentation";

export function NotificationStatusBadge({ status }: { status: NotificationStatus }) {
  return <span className="notification-status" data-delivery={status}>{deliveryLabels[status]}</span>;
}
