import type { Pool, PoolClient } from "pg";
import type {
  ClaimedNotification,
  ClaimNotificationOptions,
  CreateNotificationInput,
  FinalizeExhaustedNotificationsOptions,
  Notification,
  NotificationChannel,
  NotificationEventType,
  NotificationHistoryDetail,
  NotificationHistoryItem,
  NotificationHistoryOptions,
  RecordNotificationFailureOptions,
} from "../types/notification.types.js";

export const NOTIFICATION_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const retryWindow = `INTERVAL '${NOTIFICATION_RETRY_WINDOW_MS} milliseconds'`;

// Evaluate time after locking so a worker waiting on the row cannot use a stale lease.
const lockPending = (condition: string) => `
  SELECT locked.*, clock_timestamp() AS at FROM (
    SELECT id, claim_expires_at, attempts, first_attempt_at, delivery_uncertain FROM notifications
    WHERE id = $1 AND status = 'PENDING' ${condition} FOR UPDATE
  ) AS locked`;
const lockOwnedClaim = lockPending("AND claim_token = $2 AND claim_expires_at > statement_timestamp()");

// The worker records known failure codes. Legacy or unexpected diagnostics stay private.
const historyFailureCodes = [
  "rate_limit_exceeded", "concurrent_idempotent_requests", "temporary_provider_failure",
  "delivery_disabled", "test_recipient_mismatch", "sender_mismatch", "authentication_error",
  "validation_error", "invalid_idempotency_key", "provider_rejected", "daily_quota_exceeded",
  "monthly_quota_exceeded", "incident_budget_exhausted", "network_error", "request_timeout", "invalid_provider_response",
  "invalid_idempotent_request", "idempotency_window_expired", "recipient_ineligible", "delivery_attempts_exhausted",
] as const;

const historyColumns = `n.id, n.incident_id, m.id AS monitor_id, m.name AS monitor_name,
  n.event_type, n.channel, n.status, n.recipient, n.attempts,
  to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(n.sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sent_at,
  to_char(n.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,
  CASE WHEN n.last_error IS NULL THEN NULL
    WHEN n.last_error = ANY($2::text[]) THEN n.last_error ELSE 'delivery_failed' END AS failure_reason`;

// Monitor ownership persists after soft deletion and is independent of the address a message targeted.
const ownedNotificationHistory = `FROM notifications AS n
  JOIN incidents AS i ON i.id = n.incident_id
  JOIN monitors AS m ON m.id = i.monitor_id WHERE m.user_id = $1`;

type NotificationHistoryRow = Omit<NotificationHistoryItem, "sent_at" | "failure_reason"> & {
  sent_at: string | null;
  failure_reason: string | null;
};

function toHistoryItem({ sent_at, failure_reason, ...item }: NotificationHistoryRow): NotificationHistoryItem {
  return {
    ...item,
    ...(sent_at === null ? {} : { sent_at }),
    ...(failure_reason === null ? {} : { failure_reason }),
  };
}

export async function listNotificationsByUser(
  db: Pick<Pool, "query">,
  userId: string,
  options: NotificationHistoryOptions,
): Promise<NotificationHistoryItem[]> {
  const values: (string | readonly string[] | number)[] = [userId, historyFailureCodes, options.from, options.to];
  const filters = ["n.created_at >= $3::timestamptz", "n.created_at < $4::timestamptz"];
  for (const [column, value] of [
    ["i.monitor_id", options.monitor_id], ["n.incident_id", options.incident_id], ["n.status", options.status],
    ["n.event_type", options.event_type], ["n.channel", options.channel],
  ]) {
    if (value !== undefined) filters.push(`${column} = $${values.push(value)}`);
  }
  if (options.before) {
    const createdAt = values.push(options.before.created_at);
    const id = values.push(options.before.id);
    filters.push(`(n.created_at, n.id) < ($${createdAt}::timestamptz, $${id}::uuid)`);
  }
  const limit = values.push(options.limit);
  const { rows } = await db.query<NotificationHistoryRow>(
    `SELECT ${historyColumns} ${ownedNotificationHistory}
     AND ${filters.join(" AND ")} ORDER BY n.created_at DESC, n.id DESC LIMIT $${limit}`,
    values,
  );
  return rows.map(toHistoryItem);
}

export async function findNotificationByIdForUser(
  db: Pick<Pool, "query">,
  userId: string,
  notificationId: string,
): Promise<NotificationHistoryDetail | null> {
  const { rows: [row] } = await db.query<NotificationHistoryRow & Pick<Notification, "delivery_uncertain">>(
    `SELECT ${historyColumns}, n.delivery_uncertain ${ownedNotificationHistory} AND n.id = $3`,
    [userId, historyFailureCodes, notificationId],
  );
  if (!row) return null;
  const { delivery_uncertain, ...item } = row;
  return { ...toHistoryItem(item), delivery_uncertain };
}

/** Create a notification on the caller's transaction or return the existing delivery record. */
export async function createNotification(
  client: PoolClient,
  { incident_id, event_type, channel = "EMAIL", recipient, template_data }: CreateNotificationInput,
): Promise<Notification> {
  const { rows: [inserted] } = await client.query<Notification>(
    `INSERT INTO notifications (incident_id, event_type, channel, recipient, template_data)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (incident_id, event_type, channel) DO NOTHING
     RETURNING *`,
    [incident_id, event_type, channel, recipient, JSON.stringify(template_data)],
  );
  if (inserted) return inserted;

  // A separate statement can see a concurrent insert that committed while ON CONFLICT was waiting.
  const existing = await findNotificationByIncidentEvent(client, incident_id, event_type, channel);
  if (!existing) throw new Error("Conflicting notification could not be read");
  return existing;
}

export async function findNotificationById(
  db: Pick<Pool, "query">,
  notificationId: string,
): Promise<Notification | null> {
  const { rows: [notification] } = await db.query<Notification>(
    "SELECT * FROM notifications WHERE id = $1",
    [notificationId],
  );
  return notification ?? null;
}

export async function hasVerifiedNotificationRecipient(
  db: Pick<Pool, "query">,
  notificationId: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM notifications AS n
     JOIN incidents AS i ON i.id = n.incident_id
     JOIN monitors AS m ON m.id = i.monitor_id
     JOIN users AS u ON u.id = m.user_id
     WHERE n.id = $1 AND u.email = n.recipient AND u.email_verified_at IS NOT NULL`,
    [notificationId],
  );
  return rowCount === 1;
}

export async function findNotificationByIncidentEvent(
  db: Pick<Pool, "query">,
  incidentId: string,
  eventType: NotificationEventType,
  channel: NotificationChannel,
): Promise<Notification | null> {
  const { rows: [notification] } = await db.query<Notification>(
    "SELECT * FROM notifications WHERE incident_id = $1 AND event_type = $2 AND channel = $3",
    [incidentId, eventType, channel],
  );
  return notification ?? null;
}

export async function claimNotification(
  db: Pick<Pool, "query">,
  notificationId: string,
  { preparedEmail, claimDurationMs, maxAttempts, providerTimeoutMs }: ClaimNotificationOptions,
): Promise<ClaimedNotification | null> {
  const { rows: [notification] } = await db.query<ClaimedNotification>(
    `WITH claim AS MATERIALIZED (${lockPending("")})
     UPDATE notifications AS n SET
       claim_token = gen_random_uuid(), claim_expires_at = claim.at + $3 * INTERVAL '1 millisecond',
       attempts = n.attempts + 1, first_attempt_at = COALESCE(n.first_attempt_at, claim.at),
       prepared_email = COALESCE(n.prepared_email, $2::jsonb),
       delivery_uncertain = n.delivery_uncertain OR claim.claim_expires_at IS NOT NULL, next_attempt_at = NULL
     FROM claim WHERE n.id = claim.id
       AND (claim.claim_expires_at IS NULL OR claim.claim_expires_at <= claim.at)
       AND (n.next_attempt_at IS NULL OR n.next_attempt_at <= claim.at)
       AND n.attempts < $4 AND (n.prepared_email IS NOT NULL OR $2::jsonb IS NOT NULL)
       AND (n.first_attempt_at IS NULL OR n.first_attempt_at + ${retryWindow} > claim.at + $5 * INTERVAL '1 millisecond')
     RETURNING n.*`,
    [notificationId, preparedEmail === null ? null : JSON.stringify(preparedEmail), claimDurationMs, maxAttempts, providerTimeoutMs],
  );
  return notification ?? null;
}

export async function markNotificationSent(
  db: Pick<Pool, "query">,
  notificationId: string,
  claimToken: string,
  providerMessageId: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `WITH claim AS MATERIALIZED (${lockOwnedClaim})
     UPDATE notifications AS n SET status = 'SENT', provider_message_id = $3, sent_at = claim.at,
       completed_at = claim.at, claim_token = NULL, claim_expires_at = NULL, last_error = NULL,
       delivery_uncertain = false, next_attempt_at = NULL
     FROM claim WHERE n.id = claim.id AND claim.claim_expires_at > claim.at`,
    [notificationId, claimToken, providerMessageId],
  );
  return rowCount === 1;
}

export async function recordNotificationFailure(
  db: Pick<Pool, "query">,
  notificationId: string,
  claimToken: string,
  { errorCode, uncertain, retryDelayMs, maxAttempts, providerTimeoutMs }: RecordNotificationFailureOptions,
): Promise<Pick<Notification, "status" | "next_attempt_at"> | null> {
  const safeCode = /^[a-z][a-z_]{0,99}$/.test(errorCode) ? errorCode : "delivery_failed";
  const { rows: [notification] } = await db.query<Pick<Notification, "status" | "next_attempt_at">>(
    `WITH claim AS MATERIALIZED (${lockOwnedClaim}), decision AS (
       SELECT id, at, delivery_uncertain OR $4 AS uncertain,
         CASE WHEN attempts < $6 AND first_attempt_at + ${retryWindow} >
           at + ($5::double precision + $7::double precision) * INTERVAL '1 millisecond'
           THEN at + $5 * INTERVAL '1 millisecond' END AS retry_at
       FROM claim WHERE claim_expires_at > at
     )
     UPDATE notifications AS n SET status = CASE WHEN decision.retry_at IS NOT NULL THEN 'PENDING'
         WHEN decision.uncertain THEN 'UNKNOWN' ELSE 'FAILED' END,
       completed_at = CASE WHEN decision.retry_at IS NULL THEN decision.at END,
       claim_token = NULL, claim_expires_at = NULL, last_error = $3,
       delivery_uncertain = decision.uncertain, next_attempt_at = decision.retry_at
     FROM decision WHERE n.id = decision.id RETURNING n.status, n.next_attempt_at`,
    [notificationId, claimToken, safeCode, uncertain, retryDelayMs ?? null, maxAttempts, providerTimeoutMs],
  );
  return notification ?? null;
}

/** Suppress an ineligible notification unless another worker still owns delivery. */
export async function suppressNotification(
  db: Pick<Pool, "query">,
  notificationId: string,
): Promise<"SUPPRESSED" | "UNKNOWN" | null> {
  const { rows: [notification] } = await db.query<{ status: "SUPPRESSED" | "UNKNOWN" }>(
    `WITH claim AS MATERIALIZED (${lockPending("")})
     UPDATE notifications AS n SET
       status = CASE WHEN n.delivery_uncertain OR claim.claim_expires_at IS NOT NULL THEN 'UNKNOWN' ELSE 'SUPPRESSED' END,
       delivery_uncertain = n.delivery_uncertain OR claim.claim_expires_at IS NOT NULL,
       completed_at = claim.at, claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL,
       last_error = 'recipient_ineligible'
     FROM claim WHERE n.id = claim.id AND (claim.claim_expires_at IS NULL OR claim.claim_expires_at <= claim.at)
     RETURNING n.status`,
    [notificationId],
  );
  return notification?.status ?? null;
}

export async function finalizeExhaustedNotifications(
  db: Pick<Pool, "query">,
  { batchSize, maxAttempts, providerTimeoutMs, notificationId }: FinalizeExhaustedNotificationsOptions,
): Promise<number> {
  const { rowCount } = await db.query(
    `WITH candidates AS (
       SELECT id FROM notifications WHERE status = 'PENDING' AND (first_attempt_at IS NOT NULL OR attempts > 0)
         AND ($4::uuid IS NULL OR id = $4)
         AND (claim_expires_at IS NULL OR claim_expires_at <= statement_timestamp())
         AND (attempts >= $2 OR first_attempt_at + ${retryWindow} <= statement_timestamp() + $3 * INTERVAL '1 millisecond')
       ORDER BY first_attempt_at, id LIMIT $1 FOR UPDATE SKIP LOCKED
     )
     UPDATE notifications AS n SET
       status = CASE WHEN n.delivery_uncertain OR n.claim_token IS NOT NULL THEN 'UNKNOWN' ELSE 'FAILED' END,
       delivery_uncertain = n.delivery_uncertain OR n.claim_token IS NOT NULL,
       completed_at = clock_timestamp(), claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL,
       last_error = COALESCE(n.last_error, CASE WHEN n.attempts >= $2 THEN 'delivery_attempts_exhausted'
                                              ELSE 'idempotency_window_expired' END)
     FROM candidates WHERE n.id = candidates.id`,
    [batchSize, maxAttempts, providerTimeoutMs, notificationId ?? null],
  );
  return rowCount ?? 0;
}
