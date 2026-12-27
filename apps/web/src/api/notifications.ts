import type { AuthenticatedRequest } from "./client";

export const notificationStatuses = ["PENDING", "SENT", "FAILED", "SUPPRESSED", "UNKNOWN"] as const;
export const notificationEvents = ["OPENED", "RESOLVED"] as const;
export const notificationChannels = ["EMAIL"] as const;
export type NotificationStatus = typeof notificationStatuses[number];
export type NotificationEvent = typeof notificationEvents[number];
export type NotificationChannel = typeof notificationChannels[number];

const reasonCodes = [
  "rate_limit_exceeded", "concurrent_idempotent_requests", "temporary_provider_failure",
  "delivery_disabled", "test_recipient_mismatch", "sender_mismatch", "authentication_error",
  "validation_error", "invalid_idempotency_key", "provider_rejected", "daily_quota_exceeded",
  "monthly_quota_exceeded", "incident_budget_exhausted", "network_error", "request_timeout", "invalid_provider_response",
  "invalid_idempotent_request", "idempotency_window_expired", "recipient_ineligible", "delivery_attempts_exhausted", "delivery_failed",
] as const;
export type NotificationReason = typeof reasonCodes[number];
const safeReasonCodes = new Set<string>(reasonCodes);

export interface IncidentNotification {
  id: string;
  incident_id: string;
  monitor_id: string;
  monitor_name: string;
  event_type: NotificationEvent;
  channel: NotificationChannel;
  status: NotificationStatus;
  attempts: number;
  created_at: string;
  completed_at: string | null;
  sent_at?: string;
}

export interface NotificationRecord extends IncidentNotification {
  failure_reason?: NotificationReason;
}

export interface NotificationDetails extends NotificationRecord {
  delivery_uncertain: boolean;
}

export interface NotificationFilters {
  monitor_id?: string;
  incident_id?: string;
  status?: NotificationStatus;
  event_type?: NotificationEvent;
  channel?: NotificationChannel;
  from?: string;
  to?: string;
}

type ApiNotification = IncidentNotification & { recipient: string; failure_reason?: string };
interface NotificationPage {
  items: ApiNotification[];
  next_cursor: string | null;
}

function safeNotification({ id, incident_id, monitor_id, monitor_name, event_type, channel, status, attempts,
  created_at, sent_at, completed_at, failure_reason }: ApiNotification): NotificationRecord {
  const reason = typeof failure_reason === "string"
    ? safeReasonCodes.has(failure_reason) ? failure_reason as NotificationReason : "delivery_failed"
    : undefined;
  return { id, incident_id, monitor_id, monitor_name, event_type, channel, status, attempts, created_at, sent_at, completed_at,
    failure_reason: reason };
}

export function isNotificationUuid(value: string) {
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

export async function getNotificationPage(request: AuthenticatedRequest, filters: NotificationFilters,
  cursor: string | null, signal: AbortSignal,
) {
  const params = new URLSearchParams();
  if (cursor !== null) {
    params.set("cursor", cursor);
  } else {
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined) params.set(key, value);
    }
    params.set("limit", "20");
  }
  const page = await request<NotificationPage>(`/notifications?${params}`, { signal });
  return { items: page.items.map(safeNotification), next_cursor: page.next_cursor };
}

export async function getNotificationDetails(request: AuthenticatedRequest, id: string, signal: AbortSignal): Promise<NotificationDetails> {
  const response = await request<ApiNotification & { delivery_uncertain: boolean }>(`/notifications/${encodeURIComponent(id)}`, { signal });
  return { ...safeNotification(response), delivery_uncertain: response.delivery_uncertain };
}

export async function listIncidentNotifications(request: AuthenticatedRequest, incidentId: string,
  from: string, to: string, signal: AbortSignal,
) {
  const records: IncidentNotification[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof getNotificationPage>> = await getNotificationPage(request,
      { incident_id: incidentId, from, to }, cursor, signal);
    records.push(...page.items
      .filter(item => item.incident_id.toLowerCase() === incidentId.toLowerCase())
      .map(({ failure_reason: _reason, ...item }) => item));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return records;
}
