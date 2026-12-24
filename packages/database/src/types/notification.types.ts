import type { MonitorCheckErrorType } from "./monitor-check.types.js";

export type NotificationStatus = "PENDING" | "SENT" | "FAILED" | "SUPPRESSED" | "UNKNOWN";
export type NotificationEventType = "OPENED" | "RESOLVED";
export type NotificationChannel = "EMAIL";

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
