import type { Pool, PoolClient } from "pg";
import type {
  CreateMonitorCheckInput,
  InsertMonitorCheckResult,
  MonitorCheck,
  MonitorCheckErrorType,
} from "../types/monitor-check.types.js";

const checkColumns = `id::text AS id, monitor_id, outbox_event_id, config_version, worker_id,
  to_char(scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS scheduled_at,
  started_at, completed_at, response_time_ms, status_code, response_size_bytes::text AS response_size_bytes,
  is_success, error_type, error_message`;

const errorDescriptions: Record<MonitorCheckErrorType, string> = {
  TIMEOUT: "Request timed out",
  DNS_ERROR: "DNS lookup failed",
  CONNECTION_ERROR: "Connection failed",
  TLS_ERROR: "TLS connection failed",
  UNEXPECTED_STATUS: "Unexpected HTTP status",
  RESPONSE_TOO_LARGE: "Response exceeded the size limit",
  NETWORK_ERROR: "Network request failed",
};

/** Insert a completed check on the caller's transaction. */
export async function insertMonitorCheck(client: PoolClient, input: CreateMonitorCheckInput): Promise<InsertMonitorCheckResult> {
  const responseSize = input.response_size_bytes ?? null;
  if (typeof responseSize === "number" && !Number.isSafeInteger(responseSize)) {
    throw new RangeError("response_size_bytes must be a safe integer when supplied as a number");
  }
  const errorType = input.error_type ?? null;
  const { rows: [inserted] } = await client.query<MonitorCheck>(
    `INSERT INTO monitor_checks (
       monitor_id, outbox_event_id, config_version, worker_id, scheduled_at, started_at, completed_at,
       response_time_ms, status_code, response_size_bytes, is_success, error_type, error_message
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (monitor_id, scheduled_at) DO NOTHING
     RETURNING ${checkColumns}`,
    [
      input.monitor_id, input.outbox_event_id, input.config_version, input.worker_id, input.scheduled_at,
      input.started_at, input.completed_at, input.response_time_ms ?? null, input.status_code ?? null,
      responseSize, input.is_success, errorType, errorType === null ? null : errorDescriptions[errorType],
    ],
  );
  if (inserted) return { status: "inserted", check: inserted };

  // A new statement can see the concurrent insert that committed while ON CONFLICT waited.
  const existing = await findMonitorCheckBySlot(client, input.monitor_id, input.scheduled_at);
  if (!existing) throw new Error("Existing monitor check could not be read");
  return { status: "already_exists", check: existing };
}

export async function findMonitorCheckBySlot(
  db: Pick<Pool, "query">,
  monitorId: string,
  scheduledAt: string | Date,
): Promise<MonitorCheck | null> {
  const { rows: [check] } = await db.query<MonitorCheck>(
    `SELECT ${checkColumns} FROM monitor_checks WHERE monitor_id = $1 AND scheduled_at = $2`,
    [monitorId, scheduledAt],
  );
  return check ?? null;
}
