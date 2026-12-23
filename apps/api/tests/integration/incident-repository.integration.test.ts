import { randomUUID } from "node:crypto";
import {
  createIncident,
  createMonitorWithState,
  createUser,
  findActiveIncident,
  resolveIncident,
  withTransaction,
  type CreateIncidentInput,
  type CreateIncidentResult,
  type Incident,
  type IncidentResolutionReason,
} from "@argus/database";
import { beforeEach, expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const { db, schema } = createIntegrationContext();
const firstFailure = new Date("2000-01-01T00:00:00Z");
let input: CreateIncidentInput;

beforeEach(async () => {
  const owner = await createUser(db, { name: "Incident Owner", email: "incident-owner@example.test" });
  const monitor = await createMonitorWithState(db, owner.id, { name: "Homepage", url: "https://example.test/" });
  input = { monitor_id: monitor.id, config_version: monitor.config_version, started_at: firstFailure, failure_reason: "TIMEOUT" };
});

function insert(overrides: Partial<CreateIncidentInput> = {}) {
  return withTransaction(db, (client) => createIncident(client, { ...input, ...overrides }));
}

async function openIncident(): Promise<Incident> {
  const result = await insert();
  if (result.status !== "created") throw new Error("Expected a new incident");
  return result.incident;
}

function resolve(reason: IncidentResolutionReason = "RECOVERED") {
  return withTransaction(db, (client) => resolveIncident(client, input.monitor_id, reason));
}

async function databaseTime() {
  const { rows: [{ timestamp }] } = await db.query<{ timestamp: Date }>("SELECT clock_timestamp() AS timestamp");
  return timestamp.getTime();
}

test("creates and retrieves an active incident with the first failure and database detection timestamps", async () => {
  expect(await findActiveIncident(db, input.monitor_id)).toBeNull();
  const before = await databaseTime();
  const incident = await openIncident();
  const after = await databaseTime();
  expect(incident).toEqual({
    ...input, id: expect.stringMatching(/^[0-9a-f-]{36}$/), detected_at: expect.any(Date), created_at: expect.any(Date),
    resolved_at: null, resolution_reason: null,
  });
  expect(incident.detected_at.getTime()).toBeGreaterThanOrEqual(before);
  expect(incident.detected_at.getTime()).toBeLessThanOrEqual(after);
  expect(await findActiveIncident(db, input.monitor_id)).toEqual(incident);
  expect(await findActiveIncident(db, randomUUID())).toBeNull();
});

test("retains multiple historical incidents and enforces the active constraint only for unresolved records", async () => {
  const first = await openIncident();
  expect(await insert({ config_version: 2 })).toEqual({ status: "conflict" });
  expect(await resolve()).toMatchObject({ id: first.id });

  const second = await openIncident();
  expect(second.id).not.toBe(first.id);
  expect(await resolve("CONFIGURATION_CHANGED")).toMatchObject({ id: second.id });
  const active = await openIncident();

  expect(await findActiveIncident(db, input.monitor_id)).toEqual(active);
  const { rows } = await db.query<Incident>("SELECT * FROM incidents WHERE monitor_id = $1", [input.monitor_id]);
  expect(rows).toHaveLength(3);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: first.id, resolution_reason: "RECOVERED", resolved_at: expect.any(Date) }),
    expect.objectContaining({ id: second.id, resolution_reason: "CONFIGURATION_CHANGED", resolved_at: expect.any(Date) }),
    active,
  ]));
});

test("returns an explicit conflict and keeps the caller's transaction usable", async () => {
  const first = await openIncident();
  await withTransaction(db, async (client) => {
    expect(await createIncident(client, { ...input, failure_reason: "DNS_ERROR" })).toEqual({ status: "conflict" });
    expect(await findActiveIncident(client, input.monitor_id)).toEqual(first);
  });
});

test("concurrent creates leave one active incident when the first transaction commits", async () => {
  let competing!: Promise<CreateIncidentResult>;
  const first = await withTransaction(db, async (client) => {
    const result = await createIncident(client, input);
    competing = insert({ failure_reason: "DNS_ERROR" });
    await expect.poll(async () => {
      const { rows: [{ waiting }] } = await db.query<{ waiting: boolean }>(
        `SELECT EXISTS (SELECT FROM pg_stat_activity
         WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE $2) AS waiting`,
        [schema, "INSERT INTO incidents%"],
      );
      return waiting;
    }).toBe(true);
    return result;
  });
  expect(await competing).toEqual({ status: "conflict" });
  expect(first).toEqual({ status: "created", incident: await findActiveIncident(db, input.monitor_id) });
  expect((await db.query("SELECT id FROM incidents")).rowCount).toBe(1);
});

test.each<IncidentResolutionReason>(["RECOVERED", "CONFIGURATION_CHANGED", "MONITOR_RESUMED", "MONITOR_DELETED"])(
  "resolves with %s and preserves the result on a repeated call",
  async (reason) => {
    expect(await resolve()).toBeNull();
    const incident = await openIncident();
    const before = await databaseTime();
    const resolved = await resolve(reason);
    const after = await databaseTime();
    expect(resolved).toEqual({ ...incident, resolved_at: expect.any(Date), resolution_reason: reason });
    expect(resolved!.resolved_at!.getTime()).toBeGreaterThanOrEqual(before);
    expect(resolved!.resolved_at!.getTime()).toBeLessThanOrEqual(after);
    expect(await findActiveIncident(db, input.monitor_id)).toBeNull();
    expect(await resolve(reason === "RECOVERED" ? "MONITOR_DELETED" : "RECOVERED")).toBeNull();
    expect((await db.query<Incident>("SELECT * FROM incidents WHERE id = $1", [incident.id])).rows).toEqual([resolved]);
  },
);

test("concurrent resolvers update the active incident only once", async () => {
  const incident = await openIncident();
  const resolutions = await Promise.all([resolve("RECOVERED"), resolve("MONITOR_DELETED")]);
  const resolved = resolutions.filter((result) => result !== null);
  expect(resolved).toHaveLength(1);
  expect((await db.query<Incident>("SELECT * FROM incidents WHERE id = $1", [incident.id])).rows).toEqual(resolved);
});

test("enforces incident version, time ordering, and allowed resolution metadata", async () => {
  await expect(insert({ config_version: 0 })).rejects.toMatchObject({ code: "23514", constraint: "incidents_config_version_positive" });
  await expect(insert({ started_at: new Date("9999-01-01T00:00:00Z") }))
    .rejects.toMatchObject({ code: "23514", constraint: "incidents_start_not_after_detection" });
  await expect(insert({ monitor_id: randomUUID() })).rejects.toMatchObject({ code: "23503" });

  const incident = await openIncident();
  const update = "UPDATE incidents SET resolved_at = $2, resolution_reason = $3 WHERE id = $1";
  await expect(db.query(update, [incident.id, firstFailure, "RECOVERED"]))
    .rejects.toMatchObject({ code: "23514", constraint: "incidents_resolution_not_before_detection" });
  const updateReason = `UPDATE incidents
    SET resolved_at = CASE WHEN $2::boolean THEN detected_at END, resolution_reason = $3 WHERE id = $1`;
  for (const [resolved, resolutionReason] of [[false, "RECOVERED"], [true, null], [true, "OTHER"]]) {
    await expect(db.query(updateReason, [incident.id, resolved, resolutionReason]))
      .rejects.toMatchObject({ code: "23514", constraint: "incidents_resolution_reason_valid" });
  }
  expect(await findActiveIncident(db, input.monitor_id)).toEqual(incident);
});

test("rolls back creation and resolution in the caller's transaction", async () => {
  await expect(withTransaction(db, async (client) => {
    expect((await createIncident(client, input)).status).toBe("created");
    expect(await resolveIncident(client, input.monitor_id, "RECOVERED")).toMatchObject({ resolved_at: expect.any(Date) });
    throw new Error("Incident transaction rolled back");
  })).rejects.toThrow("Incident transaction rolled back");
  expect((await db.query("SELECT id FROM incidents")).rowCount).toBe(0);

  const incident = await openIncident();
  await expect(withTransaction(db, async (client) => {
    expect(await resolveIncident(client, input.monitor_id, "MONITOR_DELETED")).toMatchObject({ id: incident.id });
    throw new Error("Resolution transaction rolled back");
  })).rejects.toThrow("Resolution transaction rolled back");
  expect(await findActiveIncident(db, input.monitor_id)).toEqual(incident);
});

test("creates the partial active index and the ordered history index and cascades physical deletes", async () => {
  const { rows } = await db.query<{ indexdef: string }>(
    "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'incidents'",
  );
  expect(rows.map(({ indexdef }) => indexdef)).toEqual(expect.arrayContaining([
    expect.stringMatching(/CREATE UNIQUE INDEX .* USING btree \(monitor_id\) WHERE \(resolved_at IS NULL\)$/),
    expect.stringMatching(/USING btree \(monitor_id, detected_at DESC, id DESC\)$/),
  ]));
  await openIncident();
  await resolve();
  await openIncident();
  await db.query("DELETE FROM monitors WHERE id = $1", [input.monitor_id]);
  expect((await db.query("SELECT id FROM incidents")).rowCount).toBe(0);
});
