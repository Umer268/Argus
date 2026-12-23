import type { Pool, PoolClient } from "pg";
import type { CreateIncidentInput, CreateIncidentResult, Incident, IncidentResolutionReason } from "../types/incident.types.js";

const incidentColumns = `id, monitor_id, config_version, started_at, detected_at, resolved_at,
  failure_reason, resolution_reason, created_at`;

/** Open an incident on the caller's transaction. */
export async function createIncident(client: PoolClient, input: CreateIncidentInput): Promise<CreateIncidentResult> {
  const { rows: [incident] } = await client.query<Incident>(
    `INSERT INTO incidents (monitor_id, config_version, started_at, detected_at, failure_reason)
     VALUES ($1, $2, $3, statement_timestamp(), $4)
     ON CONFLICT (monitor_id) WHERE resolved_at IS NULL DO NOTHING
     RETURNING ${incidentColumns}`,
    [input.monitor_id, input.config_version, input.started_at, input.failure_reason],
  );
  return incident ? { status: "created", incident } : { status: "conflict" };
}

export async function findActiveIncident(db: Pick<Pool, "query">, monitorId: string): Promise<Incident | null> {
  const { rows: [incident] } = await db.query<Incident>(
    `SELECT ${incidentColumns} FROM incidents WHERE monitor_id = $1 AND resolved_at IS NULL`,
    [monitorId],
  );
  return incident ?? null;
}

/** Resolve an active incident on the caller's transaction. */
export async function resolveIncident(
  client: PoolClient,
  monitorId: string,
  resolutionReason: IncidentResolutionReason,
): Promise<Incident | null> {
  const { rows: [incident] } = await client.query<Incident>(
    `UPDATE incidents SET resolved_at = clock_timestamp(), resolution_reason = $2
     WHERE monitor_id = $1 AND resolved_at IS NULL
     RETURNING ${incidentColumns}`,
    [monitorId, resolutionReason],
  );
  return incident ?? null;
}
