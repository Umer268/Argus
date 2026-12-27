import type { MonitorCheckErrorType } from "./monitor-check.types.js";

export const notificationStatuses = ["PENDING", "SENT", "FAILED", "SUPPRESSED", "UNKNOWN"] as const;
export const notificationEventTypes = ["OPENED", "RESOLVED"] as const;
export const notificationChannels = ["EMAIL"] as const;

export type NotificationStatus = typeof notificationStatuses[number];
export type NotificationEventType = typeof notificationEventTypes[number];
export type NotificationChannel = typeof notificationChannels[number];

export interface PreparedNotificationEmail {
  readonly sender: string;
  readonly recipient: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

/** Safe incident details captured at the transition. Timestamps are UTC ISO 8601 strings. */
export interface NotificationTemplateData {
  readonly monitorId: string;
  readonly monitorName?: string;
  readonly endpointOrigin?: string;
  readonly httpStatus?: number;
  readonly startedAt: string;
  readonly detectedAt: string;
  readonly resolvedAt: string | null;
  readonly failureReason?: MonitorCheckErrorType;
}

export interface Notification {
  id: string;
  incident_id: string;
  event_type: NotificationEventType;
  channel: NotificationChannel;
  readonly recipient: string;
  readonly template_data: NotificationTemplateData;
  status: NotificationStatus;
  attempts: number;
  claim_token: string | null;
  claim_expires_at: Date | null;
  first_attempt_at: Date | null;
  readonly prepared_email: PreparedNotificationEmail | null;
  delivery_uncertain: boolean;
  next_attempt_at: Date | null;
  provider_message_id: string | null;
  last_error: string | null;
  created_at: Date;
  sent_at: Date | null;
  completed_at: Date | null;
}

export interface NotificationHistoryItem extends Pick<
  Notification, "id" | "incident_id" | "event_type" | "channel" | "status" | "recipient" | "attempts"
> {
  monitor_id: string;
  monitor_name: string;
  created_at: string;
  sent_at?: string;
  completed_at: string | null;
  failure_reason?: string;
}

export type NotificationHistoryDetail = NotificationHistoryItem & Pick<Notification, "delivery_uncertain">;

export interface NotificationHistoryOptions {
  monitor_id?: string;
  incident_id?: string;
  status?: NotificationStatus;
  event_type?: NotificationEventType;
  channel?: NotificationChannel;
  from: string;
  to: string;
  limit: number;
  before?: Pick<NotificationHistoryItem, "created_at" | "id">;
}

export interface ClaimedNotification extends Notification {
  status: "PENDING";
  claim_token: string;
  claim_expires_at: Date;
  first_attempt_at: Date;
  readonly prepared_email: PreparedNotificationEmail;
}

export interface NotificationAttemptLimits {
  maxAttempts: number;
  providerTimeoutMs: number;
}

export interface ClaimNotificationOptions extends NotificationAttemptLimits {
  claimDurationMs: number;
  preparedEmail: PreparedNotificationEmail | null;
}

export interface RecordNotificationFailureOptions extends NotificationAttemptLimits {
  errorCode: string;
  uncertain: boolean;
  retryDelayMs?: number;
}

export interface FinalizeExhaustedNotificationsOptions extends NotificationAttemptLimits {
  batchSize: number;
  notificationId?: string;
}

export interface CreateNotificationInput {
  incident_id: string;
  event_type: NotificationEventType;
  channel?: NotificationChannel;
  recipient: string;
  template_data: NotificationTemplateData;
}
