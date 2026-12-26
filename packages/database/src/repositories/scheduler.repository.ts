import type { PoolClient } from "pg";

export interface DueMonitor {
  id: string;
  config_version: number;
  scheduled_at: string;
  following_check_at: string;
}

/** Lock due monitors and calculate their slots against the start of the caller's transaction. */
export async function findDueMonitorsForUpdate(client: PoolClient, batchSize: number): Promise<DueMonitor[]> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batchSize must be a positive safe integer");
  }

  const { rows } = await client.query<DueMonitor>(
    `SELECT m.id, m.config_version,
            to_char(slot.scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS scheduled_at,
            to_char((slot.scheduled_at + cadence.period) AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS following_check_at
     FROM monitors AS m
     CROSS JOIN LATERAL (SELECT m.interval_seconds * INTERVAL '1 second' AS period) AS cadence
     CROSS JOIN LATERAL (
       SELECT date_bin(cadence.period, transaction_timestamp(), m.next_check_at) AS scheduled_at
     ) AS slot
     WHERE m.is_active AND m.deleted_at IS NULL AND m.next_check_at <= transaction_timestamp()
     ORDER BY m.next_check_at ASC, m.id ASC
     LIMIT $1
     FOR UPDATE OF m SKIP LOCKED`,
    [batchSize],
  );
  return rows;
}

/** Record selected slots in the outbox and advance their locked monitors on the caller's transaction. */
export async function persistScheduledBatch(client: PoolClient, monitors: readonly DueMonitor[]): Promise<void> {
  if (monitors.length === 0) return;

  const slots = monitors.map((monitor) => {
    // Keep millisecond keys compatible with existing jobs and preserve meaningful microseconds.
    const scheduledAt = monitor.scheduled_at.replace(/000Z$/, "Z");
    return {
      key: `${monitor.id}:${scheduledAt}`,
      payload: JSON.stringify({ monitorId: monitor.id, scheduledAt, configVersion: monitor.config_version }),
    };
  });
  const events = [slots.map(({ key }) => key), slots.map(({ payload }) => payload)];
  const inserted = await client.query(
    `INSERT INTO outbox_events (event_type, deduplication_key, payload)
     SELECT 'CHECK_SCHEDULED', key, payload FROM unnest($1::text[], $2::jsonb[]) AS slot(key, payload)
     ON CONFLICT (event_type, deduplication_key) DO NOTHING`,
    events,
  );
  if (inserted.rowCount !== monitors.length) {
    // A new snapshot can see an event that won the unique-key race during INSERT.
    const { rows: [conflict] } = await client.query<{ mismatch: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM unnest($1::text[], $2::jsonb[]) AS slot(key, payload)
         LEFT JOIN outbox_events AS event ON event.event_type = 'CHECK_SCHEDULED' AND event.deduplication_key = slot.key
         WHERE event.payload IS DISTINCT FROM slot.payload
       ) AS mismatch`, events,
    );
    if (conflict.mismatch) throw new Error("Outbox event identity already exists with a different payload");
  }
  const advanced = await client.query(
    `UPDATE monitors AS monitor SET next_check_at = slot.following_at
     FROM unnest($1::uuid[], $2::timestamptz[]) AS slot(id, following_at) WHERE monitor.id = slot.id`,
    [monitors.map(({ id }) => id), monitors.map(({ following_check_at }) => following_check_at)],
  );
  if (advanced.rowCount !== monitors.length) throw new Error("Failed to advance monitor schedule");
}
