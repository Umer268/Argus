import { Filter } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  isNotificationUuid, notificationChannels, notificationEvents, notificationStatuses,
  type NotificationFilters as Filters, type NotificationRecord,
} from "../../api/notifications";
import { parseLocalDateTime } from "../../dashboard/format";
import { Button, Input, Select } from "../../ui";
import { useMonitorInventory } from "../monitors/useMonitors";
import { deliveryLabels, notificationChannelLabels, notificationEventLabels } from "./notificationPresentation";
import { maxNotificationWindowMs } from "./useNotifications";

function readFilters(form: HTMLFormElement): Filters | string {
  const data = new FormData(form);
  const read = (name: string) => String(data.get(name) ?? "").trim();
  const monitorId = read("monitor_id");
  const incidentId = read("incident_id");
  if (monitorId && !isNotificationUuid(monitorId)) return "Choose a monitor or enter a valid monitor ID.";
  if (incidentId && !isNotificationUuid(incidentId)) return "Enter a valid incident ID.";

  const fromText = read("from");
  const toText = read("to");
  const from = fromText ? parseLocalDateTime(fromText) : undefined;
  const to = toText ? parseLocalDateTime(toText) : undefined;
  if ((fromText && !from) || (toText && !to)) return "Enter valid local dates and times.";
  const end = to?.getTime() ?? Date.now();
  if (from && +from >= end) return "The start must precede the end.";
  if (from && to && +to - +from > maxNotificationWindowMs) return "Choose a window of up to 30 days.";

  return {
    monitor_id: monitorId.toLowerCase() || undefined,
    incident_id: incidentId.toLowerCase() || undefined,
    status: notificationStatuses.find(status => status === read("status")),
    event_type: notificationEvents.find(event => event === read("event_type")),
    channel: notificationChannels.find(channel => channel === read("channel")),
    from: from?.toISOString(),
    to: to?.toISOString(),
  };
}

export function NotificationFilters({ userId, records, filters, onApply }: {
  userId: string;
  records: readonly NotificationRecord[];
  filters: Filters;
  onApply: (filters: Filters) => void;
}) {
  const monitorChoices = useId();
  const form = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const inventory = useMonitorInventory(userId, open);
  const monitors = new Map(inventory.data?.map(monitor => [monitor.id, monitor.name]));
  for (const item of records) monitors.set(item.monitor_id, item.monitor_name);
  const filterCount = Object.values(filters).filter(Boolean).length;

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = readFilters(event.currentTarget);
    if (typeof next === "string") setError(next);
    else {
      setError("");
      onApply(next);
    }
  }

  return (
    <details className="notification-filters checks-filters" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><Filter size={15} aria-hidden /> Filter notifications{filterCount > 0 ? ` (${filterCount})` : ""}</summary>
      <form noValidate ref={form} onSubmit={apply}>
        <Select label="Delivery status" name="status"><option value="">All statuses</option>
          {notificationStatuses.map(status => <option key={status} value={status}>{deliveryLabels[status]}</option>)}
        </Select>
        <Select label="Event" name="event_type"><option value="">All events</option>
          {notificationEvents.map(event => <option key={event} value={event}>{notificationEventLabels[event]}</option>)}
        </Select>
        <Select label="Channel" name="channel"><option value="">All channels</option>
          {notificationChannels.map(channel => <option key={channel} value={channel}>{notificationChannelLabels[channel]}</option>)}
        </Select>
        <Input label="Monitor" name="monitor_id" list={monitorChoices} placeholder="Choose a monitor or enter its ID" />
        <datalist id={monitorChoices}>
          {[...monitors].map(([id, name]) => <option key={id} value={id} label={name} />)}
        </datalist>
        <Input label="Incident ID" name="incident_id" placeholder="Any incident" />
        <Input label="Created from (local time)" name="from" type="datetime-local" />
        <Input label="Created before (local time)" name="to" type="datetime-local" />
        {error && <p className="text-down" role="alert">{error}</p>}
        <div className="notification-filter-actions">
          <p className="analytics-note">Date windows cover up to 30 days.</p>
          <div className="checks-filter-actions">
            <Button size="small" onClick={() => { form.current?.reset(); setError(""); onApply({}); }}>Clear filters</Button>
            <Button size="small" variant="primary" type="submit">Apply filters</Button>
          </div>
        </div>
      </form>
    </details>
  );
}
