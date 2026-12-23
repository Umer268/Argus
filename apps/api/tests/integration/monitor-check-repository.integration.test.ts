import { randomUUID } from "node:crypto";
import {
  createMonitorWithState,
  createUser,
  findMonitorCheckBySlot,
  insertMonitorCheck,
  withTransaction,
  type CreateMonitorCheckInput,
  type InsertMonitorCheckResult,
  type MonitorCheckErrorType,
} from "@argus/database";
import { beforeEach, expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const { db, schema } = createIntegrationContext();
const slot = "2026-12-23T12:34:56.123456Z";
let input: CreateMonitorCheckInput;

beforeEach(async () => {
  const owner = await createUser(db, { name: "Monitor Owner", email: "check-history@example.test" });
  const monitor = await createMonitorWithState(db, owner.id, { name: "Homepage", url: "https://example.test/" });
  input = {
    monitor_id: monitor.id,
    outbox_event_id: randomUUID(),
    config_version: 2,
    worker_id: "monitoring-worker-1",
    scheduled_at: slot,
    started_at: new Date("2026-12-23T12:34:57.000Z"),
    completed_at: new Date("2026-12-23T12:34:57.125Z"),
    response_time_ms: 125,
    status_code: 200,
    response_size_bytes: 2048,
    is_success: true,
  };
});

function insert(check: CreateMonitorCheckInput = input) {
  return withTransaction(db, (client) => insertMonitorCheck(client, check));
}

test("inserts response metadata with an independent outbox event ID", async () => {
  const result = await insert();
  expect(result).toEqual({
    status: "inserted",
    check: { ...input, id: expect.stringMatching(/^\d+$/), response_size_bytes: "2048", error_type: null, error_message: null },
  });
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toEqual(result.check);
  expect((await db.query("SELECT id FROM outbox_events WHERE id = $1", [input.outbox_event_id])).rowCount).toBe(0);
});

test("stores failed HTTP status metadata and a safe error description", async () => {
  const checkWithRawData = {
    ...input,
    is_success: false,
    status_code: 503,
    error_type: "UNEXPECTED_STATUS" as const,
    error_message: "Password=secret\0",
    response_body: "private response",
    request_headers: { Authorization: "Bearer secret" },
  };
  const { check } = await insert(checkWithRawData);
  expect(check).toEqual({
    ...input, id: expect.any(String), is_success: false, status_code: 503, response_size_bytes: "2048",
    error_type: "UNEXPECTED_STATUS", error_message: "Unexpected HTTP status",
  });
});

test("stores a timeout with nullable response fields", async () => {
  const { check } = await insert({
    ...input, is_success: false, error_type: "TIMEOUT", status_code: null, response_size_bytes: null,
    response_time_ms: null, completed_at: input.started_at,
  });
  expect(check).toMatchObject({
    is_success: false, error_type: "TIMEOUT", error_message: "Request timed out", status_code: null,
    response_size_bytes: null, response_time_ms: null, completed_at: input.started_at,
  });
});

test("retrieves an exact slot, distinguishing slots in the same millisecond", async () => {
  const adjacentSlot = "2026-12-23T12:34:56.123457Z";
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toBeNull();
  const first = await insert();
  const second = await insert({ ...input, scheduled_at: adjacentSlot });
  expect(second.status).toBe("inserted");
  expect(await findMonitorCheckBySlot(db, input.monitor_id, first.check.scheduled_at)).toEqual(first.check);
  expect(await findMonitorCheckBySlot(db, input.monitor_id, "2026-12-23T14:34:56.123457+02:00")).toEqual(second.check);
  expect(await findMonitorCheckBySlot(db, randomUUID(), slot)).toBeNull();
  expect(await findMonitorCheckBySlot(db, input.monitor_id, new Date(slot))).toBeNull();
});

test("returns the original historical result for a duplicate with different metadata", async () => {
  const first = await insert();
  const duplicate = await insert({
    ...input, outbox_event_id: randomUUID(), worker_id: "monitoring-worker-2", config_version: 3,
    is_success: false, status_code: 503, error_type: "UNEXPECTED_STATUS",
  });
  expect(duplicate).toEqual({ status: "already_exists", check: first.check });
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toEqual(first.check);
  expect((await db.query("SELECT id FROM monitor_checks")).rowCount).toBe(1);
});

test("a concurrent duplicate waits for the original insert and reads its committed result", async () => {
  let concurrent!: Promise<InsertMonitorCheckResult>;
  const first = await withTransaction(db, async (client) => {
    const result = await insertMonitorCheck(client, input);
    concurrent = insert({ ...input, worker_id: "monitoring-worker-2" });
    await expect.poll(async () => {
      const { rows: [activity] } = await db.query<{ waiting: boolean }>(
        `SELECT EXISTS (SELECT FROM pg_stat_activity
         WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE $2) AS waiting`,
        [schema, "INSERT INTO monitor_checks%"],
      );
      return activity.waiting;
    }).toBe(true);
    return result;
  });
  expect(first.status).toBe("inserted");
  expect(await concurrent).toEqual({ status: "already_exists", check: first.check });
  expect((await db.query("SELECT id FROM monitor_checks")).rowCount).toBe(1);
});

test("rejects a missing monitor and cascades history when the monitor is deleted", async () => {
  await expect(insert({ ...input, monitor_id: randomUUID() }))
    .rejects.toMatchObject({ code: "23503", constraint: "monitor_checks_monitor_id_fkey" });
  expect((await insert()).status).toBe("inserted");
  await db.query("DELETE FROM monitors WHERE id = $1", [input.monitor_id]);
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toBeNull();
});

test("enforces database constraints on measurements, timing, and check outcomes", async () => {
  const invalid: [Partial<CreateMonitorCheckInput>, string][] = [
    [{ config_version: 0 }, "monitor_checks_config_version_positive"],
    [{ completed_at: new Date(input.started_at.getTime() - 1) }, "monitor_checks_completed_after_start"],
    [{ response_time_ms: -1 }, "monitor_checks_response_time_nonnegative"],
    [{ response_size_bytes: -1n }, "monitor_checks_response_size_nonnegative"],
    [{ status_code: 99 }, "monitor_checks_status_code_valid"],
    [{ status_code: 600 }, "monitor_checks_status_code_valid"],
    [{ status_code: null }, "monitor_checks_outcome_valid"],
    [{ error_type: "TIMEOUT" }, "monitor_checks_outcome_valid"],
    [{ is_success: false, error_type: null }, "monitor_checks_outcome_valid"],
    [{ is_success: false, error_type: "DATABASE_ERROR" as MonitorCheckErrorType }, "monitor_checks_error_type_valid"],
  ];
  for (const [overrides, constraint] of invalid) {
    await expect(insert({ ...input, ...overrides })).rejects.toMatchObject({ code: "23514", constraint });
  }
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toBeNull();
});

test("rolls back a check with the caller's transaction", async () => {
  await expect(withTransaction(db, async (client) => {
    const { check } = await insertMonitorCheck(client, input);
    expect(await findMonitorCheckBySlot(client, input.monitor_id, slot)).toEqual(check);
    throw new Error("Worker transaction rolled back");
  })).rejects.toThrow("Worker transaction rolled back");
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toBeNull();
});

test("preserves generated BIGINT IDs and response sizes above the JavaScript safe integer range", async () => {
  await db.query("ALTER TABLE monitor_checks ALTER COLUMN id RESTART WITH 9007199254740993");
  const { check } = await insert({ ...input, response_size_bytes: 9_223_372_036_854_775_807n });
  expect(check).toMatchObject({ id: "9007199254740993", response_size_bytes: "9223372036854775807" });
  expect(await findMonitorCheckBySlot(db, input.monitor_id, slot)).toEqual(check);
  await expect(insert({ ...input, response_size_bytes: Number.MAX_SAFE_INTEGER + 1 })).rejects.toThrow(RangeError);
});
