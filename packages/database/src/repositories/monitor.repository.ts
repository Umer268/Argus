import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../transaction.js";
import type {
  CreateMonitorInput,
  Monitor,
  MonitorListOptions,
  MonitorState,
  MonitorWithState,
  UpdateMonitorInput,
} from "../types/monitor.types.js";
import { monitorStateColumns } from "./monitor-state.repository.js";

const monitorColumns = `m.id, m.user_id, m.name, m.url, m.method, m.interval_seconds, m.timeout_ms,
  m.expected_status, m.failure_threshold, m.recovery_threshold, m.is_active, m.next_check_at,
  m.config_version, m.deleted_at, m.created_at, m.updated_at`;
const ownedMonitor = "m.user_id = $1 AND m.id = $2 AND m.deleted_at IS NULL";
const selectMonitorsWithState = `SELECT ${monitorColumns}, s.monitor_id, s.status,
  s.consecutive_failures, s.consecutive_successes, s.failure_streak_started_at, s.last_response_time_ms, s.last_status_code,
  s.last_processed_at, s.last_checked_at, s.updated_at AS state_updated_at
  FROM monitors AS m LEFT JOIN monitor_states AS s ON s.monitor_id = m.id`;

const configurationColumns = [
  ["name", "varchar"],
  ["url", "text"],
  ["method", "varchar"],
  ["interval_seconds", "integer"],
  ["timeout_ms", "integer"],
  ["expected_status", "smallint"],
  ["failure_threshold", "smallint"],
  ["recovery_threshold", "smallint"],
] as const satisfies readonly (readonly [keyof UpdateMonitorInput, string])[];

type JoinedState = Omit<MonitorState, "updated_at"> & { state_updated_at: Date };
type MonitorWithStateRow = Monitor & (JoinedState | { [K in keyof JoinedState]: null });

function toMonitorWithState(row: MonitorWithStateRow): MonitorWithState {
  const {
    monitor_id, status, consecutive_failures, consecutive_successes, failure_streak_started_at, last_response_time_ms,
    last_status_code, last_processed_at, last_checked_at, state_updated_at, ...monitor
  } = row;
  return {
    ...monitor,
    state: monitor_id === null ? null : {
      monitor_id, status, consecutive_failures, consecutive_successes, failure_streak_started_at, last_response_time_ms,
      last_status_code, last_processed_at, last_checked_at, updated_at: state_updated_at,
    },
  };
}

export class MonitorLimitExceededError extends Error {
  constructor(readonly limit: number) {
    super("Monitor limit exceeded.");
    this.name = "MonitorLimitExceededError";
  }
}

export async function createMonitorWithState(
  pool: Pool,
  userId: string,
  input: CreateMonitorInput,
  limit?: number,
): Promise<Monitor & { state: MonitorState }> {
  return withTransaction(pool, async (client) => {
    if (limit !== undefined) {
      // Lock in a separate statement so a waiting create sees the preceding committed monitor under READ COMMITTED.
      await client.query("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE", [userId]);
      const { rowCount } = await client.query(
        "SELECT 1 FROM monitors WHERE user_id = $1 AND deleted_at IS NULL LIMIT 1 OFFSET $2",
        [userId, limit - 1],
      );
      if (rowCount) throw new MonitorLimitExceededError(limit);
    }
    const { rows: [monitor] } = await client.query<Monitor>(
      `INSERT INTO monitors AS m (
        user_id, name, url, method, interval_seconds, timeout_ms, expected_status,
        failure_threshold, recovery_threshold, is_active, next_check_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW() + $5::integer * INTERVAL '1 second')
      RETURNING ${monitorColumns}`,
      [
        userId, input.name, input.url, input.method ?? "GET", input.interval_seconds ?? 60,
        input.timeout_ms ?? 5000, input.expected_status ?? 200, input.failure_threshold ?? 3,
        input.recovery_threshold ?? 2, input.is_active ?? true,
      ],
    );
    const { rows: [state] } = await client.query<MonitorState>(
      `INSERT INTO monitor_states (monitor_id) VALUES ($1) RETURNING ${monitorStateColumns}`,
      [monitor.id],
    );
    return { ...monitor, state };
  });
}

export async function findMonitorById(
  db: Pick<Pool, "query">,
  userId: string,
  monitorId: string,
): Promise<MonitorWithState | null> {
  const { rows } = await db.query<MonitorWithStateRow>(
    `${selectMonitorsWithState} WHERE ${ownedMonitor}`,
    [userId, monitorId],
  );
  return rows[0] ? toMonitorWithState(rows[0]) : null;
}

type MonitorLifecycle = Pick<Monitor, "id" | "config_version" | "is_active" | "deleted_at">;
type MonitorCheckConfiguration = MonitorLifecycle & Pick<Monitor, "url" | "method" | "timeout_ms" | "expected_status">;
type MonitorHealthConfiguration = MonitorLifecycle & Pick<Monitor, "user_id" | "name" | "url" | "failure_threshold" | "recovery_threshold">;
const monitorLifecycleColumns = "id, config_version, is_active, deleted_at";

/** Read the configuration for a system monitoring job. */
export async function findMonitorForCheck(db: Pick<Pool, "query">, monitorId: string): Promise<MonitorCheckConfiguration | null> {
  const { rows } = await db.query<MonitorCheckConfiguration>(
    `SELECT ${monitorLifecycleColumns}, url, method, timeout_ms, expected_status FROM monitors WHERE id = $1`,
    [monitorId],
  );
  return rows[0] ?? null;
}

/** Lock a monitor, including soft-deleted rows, before processing a completed check. */
export async function lockMonitorForCheck(client: PoolClient, monitorId: string): Promise<MonitorHealthConfiguration | null> {
  const { rows } = await client.query<MonitorHealthConfiguration>(
    `SELECT ${monitorLifecycleColumns}, user_id, name, url, failure_threshold, recovery_threshold FROM monitors WHERE id = $1 FOR UPDATE`,
    [monitorId],
  );
  return rows[0] ?? null;
}

/** Call inside a transaction before reading or locking the monitor's state. */
export async function lockMonitorById(client: PoolClient, userId: string, monitorId: string): Promise<Monitor | null> {
  const { rows } = await client.query<Monitor>(
    `SELECT ${monitorColumns} FROM monitors AS m WHERE ${ownedMonitor} FOR UPDATE`,
    [userId, monitorId],
  );
  return rows[0] ?? null;
}

export async function listMonitorsByUser(
  db: Pick<Pool, "query">,
  userId: string,
  { limit = 20, offset = 0 }: MonitorListOptions = {},
): Promise<MonitorWithState[]> {
  const pageSize = Number.isSafeInteger(limit) ? Math.min(100, Math.max(0, limit)) : 20;
  const pageOffset = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
  const { rows } = await db.query<MonitorWithStateRow>(
    `${selectMonitorsWithState}
     WHERE m.user_id = $1 AND m.deleted_at IS NULL
     ORDER BY m.created_at DESC, m.id DESC LIMIT $2 OFFSET $3`,
    [userId, pageSize, pageOffset],
  );
  return rows.map(toMonitorWithState);
}

export async function updateMonitorConfig(
  db: Pick<Pool, "query">,
  userId: string,
  monitorId: string,
  input: UpdateMonitorInput,
): Promise<Monitor | null> {
  const values: (string | number)[] = [userId, monitorId];
  const assignments: string[] = [];
  const executionChanges: string[] = [];

  for (const [column, sqlType] of configurationColumns) {
    const value = input[column];
    if (value === undefined) continue;

    const parameter = `$${values.push(value)}::${sqlType}`;
    assignments.push(`${column} = ${parameter}`);
    if (column === "name") continue;

    const changed = `m.${column} IS DISTINCT FROM ${parameter}`;
    executionChanges.push(changed);
    if (column === "interval_seconds") {
      assignments.push(`next_check_at = CASE WHEN ${changed}
        THEN NOW() + ${parameter} * INTERVAL '1 second' ELSE m.next_check_at END`);
    }
  }

  if (assignments.length === 0) {
    const { rows } = await db.query<Monitor>(
      `SELECT ${monitorColumns} FROM monitors AS m WHERE ${ownedMonitor}`,
      values,
    );
    return rows[0] ?? null;
  }

  if (executionChanges.length > 0) {
    assignments.push(`config_version = CASE WHEN ${executionChanges.join(" OR ")}
      THEN m.config_version + 1 ELSE m.config_version END`);
  }
  assignments.push("updated_at = NOW()");

  const { rows } = await db.query<Monitor>(
    `UPDATE monitors AS m SET ${assignments.join(", ")}
     WHERE ${ownedMonitor} RETURNING ${monitorColumns}`,
    values,
  );
  return rows[0] ?? null;
}

export async function setMonitorActive(
  db: Pick<Pool, "query">,
  userId: string,
  monitorId: string,
  isActive: boolean,
): Promise<Monitor | null> {
  const { rows } = await db.query<Monitor>(
    `UPDATE monitors AS m
     SET is_active = $3,
         config_version = CASE WHEN m.is_active <> $3 THEN m.config_version + 1 ELSE m.config_version END,
         next_check_at = CASE WHEN $3 AND NOT m.is_active
           THEN statement_timestamp() + m.interval_seconds * INTERVAL '1 second' ELSE m.next_check_at END,
         updated_at = CASE WHEN m.is_active <> $3 THEN statement_timestamp() ELSE m.updated_at END
     WHERE ${ownedMonitor} RETURNING ${monitorColumns}`,
    [userId, monitorId, isActive],
  );
  return rows[0] ?? null;
}

export async function softDeleteMonitor(db: Pick<Pool, "query">, userId: string, monitorId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE monitors AS m
     SET deleted_at = NOW(), is_active = false, config_version = m.config_version + 1, updated_at = NOW()
     WHERE ${ownedMonitor}`,
    [userId, monitorId],
  );
  return rowCount === 1;
}
