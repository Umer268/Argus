import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../transaction.js";
import type {
  ClaimedOutboxEvent,
  ClaimOutboxEventsOptions,
  FailExhaustedEventsOptions,
  InsertOutboxEventInput,
  OutboxEvent,
  OutboxPayload,
  RecordOutboxFailureOptions,
} from "../types/outbox.types.js";

const pending = "published_at IS NULL AND failed_at IS NULL";
const available = "(claim_expires_at IS NULL OR claim_expires_at <= statement_timestamp())";
const maxStoredAttempts = 2_147_483_647;

// Capture the completion time after locking the row, since a blocked publisher can lose its lease while waiting.
const lockClaimForCompletion = `WITH completion AS MATERIALIZED (
  SELECT id, claim_expires_at, clock_timestamp() AS completed_at
  FROM (
    SELECT id, claim_expires_at FROM outbox_events
    WHERE id = $1 AND claim_token = $2 AND ${pending} AND claim_expires_at > statement_timestamp()
    FOR UPDATE
  ) AS locked_claim
)`;

function validateInteger(name: string, value: number, minimum: number, maximum = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
}

/** Insert an event on the caller's business transaction. */
export async function insertOutboxEvent<Payload extends OutboxPayload>(
  client: PoolClient,
  { event_type, deduplication_key, payload }: InsertOutboxEventInput<Payload>,
): Promise<OutboxEvent<Payload>> {
  const values = [event_type, deduplication_key, JSON.stringify(payload)];
  const { rows: [inserted] } = await client.query<OutboxEvent<Payload>>(
    `INSERT INTO outbox_events (event_type, deduplication_key, payload)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (event_type, deduplication_key) DO NOTHING
     RETURNING *`,
    values,
  );
  if (inserted) return inserted;

  // A separate statement can see a concurrent insert that committed while ON CONFLICT was waiting.
  const { rows: [existing] } = await client.query<OutboxEvent<Payload>>(
    `SELECT * FROM outbox_events
     WHERE event_type = $1 AND deduplication_key = $2 AND payload = $3::jsonb`,
    values,
  );
  if (!existing) throw new Error("Outbox event identity already exists with a different payload");
  return existing;
}

export async function claimOutboxEvents(
  pool: Pool,
  { batchSize, leaseDurationMs, maxAttempts }: ClaimOutboxEventsOptions,
): Promise<ClaimedOutboxEvent[]> {
  validateInteger("batchSize", batchSize, 0);
  validateInteger("leaseDurationMs", leaseDurationMs, 1);
  validateInteger("maxAttempts", maxAttempts, 1, maxStoredAttempts);

  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<ClaimedOutboxEvent>(
      `WITH candidates AS (
        SELECT id FROM outbox_events
        WHERE ${pending} AND next_attempt_at <= statement_timestamp() AND ${available} AND attempts < $2
        ORDER BY next_attempt_at, id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE outbox_events AS event
        SET claim_token = gen_random_uuid(),
            claim_expires_at = clock_timestamp() + $3 * INTERVAL '1 millisecond',
            attempts = event.attempts + 1
        FROM candidates WHERE event.id = candidates.id
        RETURNING event.*
      )
      SELECT * FROM claimed ORDER BY next_attempt_at, id`,
      [batchSize, maxAttempts, leaseDurationMs],
    );
    return rows;
  });
}

export async function markOutboxPublished(
  db: Pick<Pool, "query">,
  eventId: string,
  claimToken: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `${lockClaimForCompletion}
     UPDATE outbox_events AS event
     SET published_at = completion.completed_at, claim_token = NULL, claim_expires_at = NULL, last_error = NULL
     FROM completion WHERE event.id = completion.id AND completion.claim_expires_at > completion.completed_at`,
    [eventId, claimToken],
  );
  return rowCount === 1;
}

export async function recordOutboxFailure(
  db: Pick<Pool, "query">,
  eventId: string,
  claimToken: string,
  { errorMessage, retryDelayMs, maxAttempts, permanentFailure }: RecordOutboxFailureOptions,
): Promise<boolean> {
  validateInteger("retryDelayMs", retryDelayMs, 0);
  validateInteger("maxAttempts", maxAttempts, 1, maxStoredAttempts);
  const cleanMessage = errorMessage.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  const lastError = Array.from(cleanMessage).slice(0, 1000).join("");

  const { rowCount } = await db.query(
    `${lockClaimForCompletion}
     UPDATE outbox_events AS event
     SET last_error = $3, claim_token = NULL, claim_expires_at = NULL,
         next_attempt_at = completion.completed_at + $4 * INTERVAL '1 millisecond',
         failed_at = CASE WHEN $6::boolean OR event.attempts >= $5 THEN completion.completed_at END
     FROM completion WHERE event.id = completion.id AND completion.claim_expires_at > completion.completed_at`,
    [eventId, claimToken, lastError, retryDelayMs, maxAttempts, permanentFailure],
  );
  return rowCount === 1;
}

export async function failExhaustedEvents(
  db: Pick<Pool, "query">,
  { batchSize, maxAttempts }: FailExhaustedEventsOptions,
): Promise<number> {
  validateInteger("batchSize", batchSize, 0);
  validateInteger("maxAttempts", maxAttempts, 1, maxStoredAttempts);

  const { rowCount } = await db.query(
    `WITH candidates AS (
      SELECT id FROM outbox_events
      WHERE ${pending} AND ${available} AND attempts >= $2
      ORDER BY next_attempt_at, id
      LIMIT $1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE outbox_events AS event
    SET failed_at = statement_timestamp(), claim_token = NULL, claim_expires_at = NULL
    FROM candidates WHERE event.id = candidates.id`,
    [batchSize, maxAttempts],
  );
  return rowCount ?? 0;
}
