import type { Pool, PoolClient } from "pg";
import type {
  CreateMonitorCheckInput,
  InsertMonitorCheckResult,
  MonitorCheck,
  MonitorCheckErrorType,
  MonitorCheckHistoryItem,
  MonitorCheckHistoryOptions,
} from "../types/monitor-check.types.js";
import { assertRawCheckHistoryAvailable, guardMonitorCheckInsert, rawCheckWindow } from "./retention.repository.js";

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

export const monitorCheckErrorTypes = Object.keys(errorDescriptions) as MonitorCheckErrorType[];

/** Return null for a missing or unowned monitor, including when it has no matching checks. */
export async function listMonitorCheckHistory(
  db: Pick<Pool, "query">,
  userId: string,
  options: MonitorCheckHistoryOptions,
): Promise<MonitorCheckHistoryItem[] | null> {
  const values: (string | boolean | number)[] = [userId, options.from, options.to];
  const filters = ["c.monitor_id = m.id", "c.scheduled_at >= $2::timestamptz", "c.scheduled_at < $3::timestamptz"];
  if (options.is_success !== undefined) filters.push(`c.is_success = $${values.push(options.is_success)}`);
  if (options.status_code !== undefined) filters.push(`c.status_code = $${values.push(options.status_code)}`);
  if (options.error_type !== undefined) filters.push(`c.error_type = $${values.push(options.error_type)}`);
  if (options.before) {
    const scheduledAt = values.push(options.before.scheduled_at);
    const id = values.push(options.before.id);
    filters.push(`(c.scheduled_at, c.id) < ($${scheduledAt}::timestamptz, $${id}::bigint)`);
  }

  const monitorFilter = options.monitor_id === undefined ? "" : `AND m.id = $${values.push(options.monitor_id)}`;
  // The left join keeps an owned monitor visible when no check matches. Both scans include archived monitors.
  const join = options.monitor_id === undefined ? "JOIN" : "LEFT JOIN";
  const limit = values.push(options.limit);
  type HistoryRow = (Omit<MonitorCheckHistoryItem, "error_message"> | { id: null; monitor_id: string | null }) & {
    unavailable_before: string | null;
  };
  const { rows } = await db.query<HistoryRow>(
    `WITH ${rawCheckWindow("$2")}
     SELECT page.*, coverage.unavailable_before
     FROM (SELECT (SELECT unavailable_before FROM raw_window) AS unavailable_before) AS coverage
     LEFT JOIN LATERAL (
       SELECT checks.id::text AS id, m.id AS monitor_id, m.name AS monitor_name,
       to_char(checks.scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS scheduled_at,
       to_char(checks.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,
       to_char(checks.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,
       checks.response_time_ms, checks.status_code, checks.response_size_bytes::text AS response_size_bytes,
       checks.is_success, checks.error_type
     FROM monitors AS m ${join} LATERAL (
       SELECT c.id, c.scheduled_at, c.started_at, c.completed_at, c.response_time_ms,
         c.status_code, c.response_size_bytes, c.is_success, c.error_type
       FROM monitor_checks AS c WHERE coverage.unavailable_before IS NULL AND ${filters.join(" AND ")}
       ORDER BY c.scheduled_at DESC, c.id DESC LIMIT $${limit}
     ) AS checks ON TRUE
     WHERE m.user_id = $1 ${monitorFilter}
     ORDER BY checks.scheduled_at DESC, checks.id DESC LIMIT $${limit}
     ) AS page ON TRUE ORDER BY page.scheduled_at DESC, page.id::bigint DESC`,
    values,
  );
  if (options.monitor_id !== undefined && rows[0].monitor_id === null) return null;
  assertRawCheckHistoryAvailable(rows[0].unavailable_before);
  return rows.flatMap(({ unavailable_before, ...row }) => row.id === null ? [] : [{
    ...row, error_message: row.error_type === null ? null : errorDescriptions[row.error_type] ?? null,
  }]);
}

/** Insert a completed check on the caller's transaction. */
export async function insertMonitorCheck(client: PoolClient, input: CreateMonitorCheckInput): Promise<InsertMonitorCheckResult> {
  await guardMonitorCheckInsert(client, input.scheduled_at);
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
