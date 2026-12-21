import type { Pool, PoolClient } from "pg";
import type { MonitorState } from "../types/monitor.types.js";

export const monitorStateColumns = `monitor_id, status, consecutive_failures, consecutive_successes,
  last_response_time_ms, last_status_code, last_processed_at, last_checked_at, updated_at`;

export async function findMonitorState(
  db: Pick<Pool, "query">,
  monitorId: string,
): Promise<MonitorState | null> {
  const { rows } = await db.query<MonitorState>(
    `SELECT ${monitorStateColumns} FROM monitor_states WHERE monitor_id = $1`,
    [monitorId],
  );
  return rows[0] ?? null;
}

/** Call inside a transaction to hold the row lock until the transaction ends. */
export async function lockMonitorState(
  client: PoolClient,
  monitorId: string,
): Promise<MonitorState | null> {
  const { rows } = await client.query<MonitorState>(
    `SELECT ${monitorStateColumns} FROM monitor_states WHERE monitor_id = $1 FOR UPDATE`,
    [monitorId],
  );
  return rows[0] ?? null;
}

/** Call inside a transaction after locking the parent monitor. */
export async function resetMonitorState(
  client: PoolClient,
  monitorId: string,
  { clearMeasurements }: { clearMeasurements: boolean },
): Promise<MonitorState> {
  const { rows } = await client.query<MonitorState>(
    `INSERT INTO monitor_states AS s (monitor_id) VALUES ($1)
     ON CONFLICT (monitor_id) DO UPDATE SET
       status = 'UNKNOWN', consecutive_failures = 0, consecutive_successes = 0,
       last_response_time_ms = CASE WHEN $2 THEN NULL ELSE s.last_response_time_ms END,
       last_status_code = CASE WHEN $2 THEN NULL ELSE s.last_status_code END,
       last_processed_at = CASE WHEN $2 THEN NULL ELSE s.last_processed_at END,
       last_checked_at = CASE WHEN $2 THEN NULL ELSE s.last_checked_at END,
       updated_at = statement_timestamp()
     RETURNING ${monitorStateColumns}`,
    [monitorId, clearMeasurements],
  );
  return rows[0];
}
