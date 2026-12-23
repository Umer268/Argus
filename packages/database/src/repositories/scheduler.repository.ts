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

/** Advance a monitor the scheduler has already locked. */
export async function updateNextCheckAt(
  client: PoolClient,
  monitorId: string,
  nextCheckAt: string | Date,
): Promise<void> {
  const { rowCount } = await client.query("UPDATE monitors SET next_check_at = $2 WHERE id = $1", [monitorId, nextCheckAt]);
  if (rowCount !== 1) throw new Error("Failed to advance monitor schedule");
}
