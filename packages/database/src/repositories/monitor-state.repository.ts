import type { Pool, PoolClient } from "pg";
import type { MonitorState } from "../types/monitor.types.js";

export const monitorStateColumns = `monitor_id, status, consecutive_failures, consecutive_successes,
  failure_streak_started_at, last_response_time_ms, last_status_code, last_processed_at, last_checked_at, updated_at`;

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

type LockedStateForCheck = Pick<MonitorState, "status" | "consecutive_failures" | "consecutive_successes"> & {
  accepts_check: boolean;
  failure_streak_started_at: string | null;
};

/** Compare scheduled slots in PostgreSQL to preserve microsecond ordering. */
export async function lockMonitorStateForCheck(
  client: PoolClient,
  monitorId: string,
  scheduledAt: string,
): Promise<LockedStateForCheck | null> {
  const { rows: [state] } = await client.query<LockedStateForCheck>(
    `SELECT status, consecutive_failures, consecutive_successes,
            to_char(failure_streak_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS failure_streak_started_at,
            (last_processed_at IS NULL OR last_processed_at < $2::timestamptz) AS accepts_check
     FROM monitor_states WHERE monitor_id = $1 FOR UPDATE`,
    [monitorId, scheduledAt],
  );
  return state ?? null;
}

type MonitorStateCheckUpdate = Pick<MonitorState,
  "status" | "consecutive_failures" | "consecutive_successes" | "last_response_time_ms" | "last_status_code"
> & {
  last_processed_at: string;
  last_checked_at: Date;
  failure_streak_started_at: string | null;
};

/** Record an accepted check after locking the monitor and its state. */
export async function updateMonitorStateForCheck(
  client: PoolClient,
  monitorId: string,
  update: MonitorStateCheckUpdate,
): Promise<void> {
  const { rowCount } = await client.query(
    `UPDATE monitor_states SET status = $2, consecutive_failures = $3, consecutive_successes = $4,
       last_response_time_ms = $5, last_status_code = $6, last_processed_at = $7, last_checked_at = $8,
       failure_streak_started_at = $9, updated_at = statement_timestamp()
     WHERE monitor_id = $1`,
    [
      monitorId, update.status, update.consecutive_failures, update.consecutive_successes,
      update.last_response_time_ms, update.last_status_code, update.last_processed_at, update.last_checked_at,
      update.failure_streak_started_at,
    ],
  );
  if (rowCount !== 1) throw new Error("Monitor state update did not affect a row");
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
       failure_streak_started_at = NULL,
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
