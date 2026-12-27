import {
  NOTIFICATION_RETRY_WINDOW_MS,
  claimNotification,
  finalizeExhaustedNotifications,
  findNotificationById,
  hasVerifiedNotificationRecipient,
  markNotificationSent,
  recordNotificationFailure,
  suppressNotification,
  type Notification,
  type NotificationAttemptLimits,
  type NotificationEventType,
  type PreparedNotificationEmail,
} from "@argus/database";
import type { IncidentNotificationJob } from "@argus/queue";
import {
  createNotificationIdempotencyKey, renderIncidentOpenedEmail, renderIncidentResolvedEmail,
  type EmailFailure, type EmailProvider, type SendEmailResult,
} from "@argus/email";

type Database = Parameters<typeof findNotificationById>[0];

export type NotificationDelivery = { mode: "disabled" } | ({ mode: "test"; recipient: string } | { mode: "production" }) & {
  sender: string;
  provider: EmailProvider;
};

export interface NotificationServiceOptions extends NotificationAttemptLimits {
  db: Database;
  delivery: NotificationDelivery;
  frontendOrigin?: string;
  claimDurationMs: number;
  retryBaseMs: number;
}

type DeliveryResult =
  | { status: Exclude<Notification["status"], "PENDING"> | "missing" | "terminal" | "mismatched" | "disabled" }
  | { status: "deferred"; retryAt: number; reason: "delivery_pending" | "persistence_failed" };

const minimumDelayMs = 100;
const maximumBackoffMs = 5 * 60_000;

function defer(retryAt: number, reason: "delivery_pending" | "persistence_failed" = "delivery_pending"): DeliveryResult {
  return { status: "deferred", retryAt: Math.max(Date.now() + minimumDelayMs, retryAt), reason };
}

function prepareEmail(notification: Notification, sender: string, frontendOrigin?: string): PreparedNotificationEmail {
  const render = notification.event_type === "OPENED" ? renderIncidentOpenedEmail : renderIncidentResolvedEmail;
  return {
    ...render({ ...notification.template_data, incidentId: notification.incident_id }, frontendOrigin),
    sender,
    recipient: notification.recipient,
    idempotencyKey: createNotificationIdempotencyKey(notification.id),
  };
}

function deliveryFailure(result: EmailFailure, attempts: number, retryBaseMs: number) {
  const uncertain = result.kind === "uncertain" || result.code === "concurrent_idempotent_requests" ||
    result.code === "temporary_provider_failure";
  const retryable = result.kind === "retryable_failure" || (result.kind === "uncertain" &&
    result.code !== "invalid_idempotent_request" && result.code !== "idempotency_window_expired");
  const backoff = Math.min(maximumBackoffMs, retryBaseMs * 2 ** (attempts - 1));
  const jitteredDelay = Math.ceil(backoff * (0.5 + Math.random() * 0.5));
  const retryDelayMs = retryable
    ? Math.min(NOTIFICATION_RETRY_WINDOW_MS, Math.max(jitteredDelay, result.retryAfterMs ?? 0))
    : undefined;
  return { errorCode: result.code, uncertain, retryDelayMs };
}

export function createNotificationService(
  { db, delivery, frontendOrigin, claimDurationMs, maxAttempts, providerTimeoutMs, retryBaseMs }: NotificationServiceOptions,
) {
  const limits = { maxAttempts, providerTimeoutMs };

  async function refreshPending(notificationId: string): Promise<DeliveryResult> {
    await finalizeExhaustedNotifications(db, { ...limits, notificationId, batchSize: 1 });
    const notification = await findNotificationById(db, notificationId);
    if (!notification) return { status: "missing" };
    if (notification.status !== "PENDING") return { status: notification.status };
    return defer(Math.max(notification.claim_expires_at?.getTime() ?? 0, notification.next_attempt_at?.getTime() ?? 0));
  }

  return async ({ notificationId, incidentId }: IncidentNotificationJob, eventType: NotificationEventType): Promise<DeliveryResult> => {
    if (delivery.mode === "disabled") return { status: "disabled" };
    const notification = await findNotificationById(db, notificationId);
    if (!notification) return { status: "missing" };
    if (notification.incident_id !== incidentId || notification.event_type !== eventType) return { status: "mismatched" };
    if (notification.status !== "PENDING") return { status: "terminal" };

    if ((delivery.mode === "test" && notification.recipient !== delivery.recipient) ||
        !await hasVerifiedNotificationRecipient(db, notificationId)) {
      const status = await suppressNotification(db, notificationId);
      return status ? { status } : refreshPending(notificationId);
    }

    const claimRequestedAt = performance.now();
    const claim = await claimNotification(db, notificationId, {
      ...limits, claimDurationMs,
      preparedEmail: notification.prepared_email ? null : prepareEmail(notification, delivery.sender, frontendOrigin),
    });
    if (!claim) return refreshPending(notificationId);

    const claimExpiresAt = claim.claim_expires_at.getTime();
    // Charge the entire database round trip to the lease and retry window, even if clocks differ.
    const requestBudgetMs = performance.now() - claimRequestedAt + providerTimeoutMs;
    if (requestBudgetMs >= claimDurationMs) return defer(claimExpiresAt);

    let result: SendEmailResult;
    const claimStartedAt = claimExpiresAt - claimDurationMs;
    if (claimStartedAt + requestBudgetMs >= claim.first_attempt_at.getTime() + NOTIFICATION_RETRY_WINDOW_MS) {
      result = { kind: "uncertain", code: "idempotency_window_expired" };
    } else {
      try {
        result = await delivery.provider.sendEmail(Object.freeze(claim.prepared_email), claim.first_attempt_at);
      } catch {
        result = { kind: "uncertain", code: "network_error" };
      }
    }

    try {
      if (result.kind === "accepted") {
        if (await markNotificationSent(db, notificationId, claim.claim_token, result.providerMessageId)) return { status: "SENT" };
      } else {
        const stored = await recordNotificationFailure(db, notificationId, claim.claim_token, {
          ...limits, ...deliveryFailure(result, claim.attempts, retryBaseMs),
        });
        if (stored?.next_attempt_at) return defer(stored.next_attempt_at.getTime());
        if (stored && stored.status !== "PENDING") return { status: stored.status };
      }
    } catch {
      // A lost confirmation may already have committed. Leave ownership and the snapshot in PostgreSQL.
      return defer(claimExpiresAt, "persistence_failed");
    }
    return refreshPending(notificationId);
  };
}
