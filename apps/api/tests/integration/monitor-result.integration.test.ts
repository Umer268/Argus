import { randomUUID } from "node:crypto";
import {
  createIncident,
  createMonitorWithState,
  createUser,
  findActiveIncident,
  findMonitorCheckBySlot,
  findMonitorState,
  findNotificationByIncidentEvent,
  withTransaction,
  type Incident,
  type Monitor,
} from "@argus/database";
import { INCIDENT_OPENED, INCIDENT_RESOLVED } from "@argus/queue";
import { beforeEach, expect, test } from "vitest";
import { deleteMonitor, pauseMonitor, resumeMonitor, updateMonitor } from "../../src/modules/monitor/monitor.service.js";
import type { HttpCheckResult } from "../../../monitor-worker/src/http/http.types.js";
import { storeMonitorResult } from "../../../monitor-worker/src/monitor-result.service.js";
import { createIntegrationContext } from "./setup.js";

const { db } = createIntegrationContext();
const ownerEmail = "result-owner@example.test";
const sensitiveUrl = "https://example.test/private?token=secret";
const timing = {
  startedAt: new Date("2000-02-03T00:00:01.000Z"),
  completedAt: new Date("2000-02-03T00:00:01.125Z"),
  responseTimeMs: 125,
};
const success = {
  ...timing, kind: "success", statusCode: 200, responseSizeBytes: 4, isSuccess: true, errorType: null, errorMessage: null,
} satisfies HttpCheckResult;
const failure = {
  ...timing, kind: "failed", statusCode: null, responseSizeBytes: null, isSuccess: false, errorType: "TIMEOUT", errorMessage: "Timed out",
} satisfies HttpCheckResult;
let monitor: Monitor;

beforeEach(async () => {
  const owner = await createUser(db, { name: "Monitor Owner", email: ownerEmail });
  monitor = await createMonitorWithState(db, owner.id, { name: "Homepage", url: sensitiveUrl });
});

function slot(index: number): string {
  return `2000-02-03T00:00:00.${String(index).padStart(6, "0")}Z`;
}

function record(index: number, result: Extract<HttpCheckResult, { kind: "success" | "failed" }> = success) {
  return storeMonitorResult(db, {
    monitorId: monitor.id, configVersion: monitor.config_version, scheduledAt: slot(index),
    outboxEventId: randomUUID(), workerId: "monitor-result-test", result,
  }, new AbortController().signal);
}

function liveState() {
  return findMonitorState(db, monitor.id);
}

async function incidents() {
  return (await db.query<Incident>("SELECT * FROM incidents WHERE monitor_id = $1", [monitor.id])).rows;
}

async function outboxEvents() {
  return (await db.query("SELECT event_type, deduplication_key, payload FROM outbox_events")).rows;
}

function notificationOutboxEvent(eventType: string, incidentId: string, notificationId: string) {
  return { event_type: eventType, deduplication_key: notificationId, payload: { incidentId, notificationId } };
}

test("an initial success moves UNKNOWN to UP and records the scheduled and completion timestamps", async () => {
  expect(await liveState()).toMatchObject({ status: "UNKNOWN", last_processed_at: null });
  expect(await record(125_456)).toBe("stored");

  expect(await liveState()).toMatchObject({
    status: "UP", consecutive_successes: 1, consecutive_failures: 0, last_response_time_ms: 125, last_status_code: 200,
    last_checked_at: timing.completedAt, failure_streak_started_at: null,
  });
  const { rows } = await db.query("SELECT last_processed_at = $2::timestamptz AS exact FROM monitor_states WHERE monitor_id = $1",
    [monitor.id, slot(125_456)]);
  expect(rows).toEqual([{ exact: true }]);
  expect(await incidents()).toEqual([]);
});

test("opening and recovery each create one notification and outbox event across duplicate checks", async () => {
  expect(await record(101, failure)).toBe("stored");
  expect(await liveState()).toMatchObject({ status: "SUSPECT", consecutive_failures: 1 });
  expect(await record(102, failure)).toBe("stored");
  expect(await findActiveIncident(db, monitor.id)).toBeNull();
  expect(await outboxEvents()).toEqual([]);
  const openingCheck = { ...failure, errorType: "UNEXPECTED_STATUS", statusCode: 503, errorMessage: sensitiveUrl } as const;
  expect(await record(103, openingCheck)).toBe("stored");
  expect(await record(103, openingCheck)).toBe("duplicate");
  const active = await findActiveIncident(db, monitor.id);
  expect(active).toMatchObject({ config_version: monitor.config_version, failure_reason: "UNEXPECTED_STATUS", resolved_at: null });
  expect(await liveState()).toMatchObject({ status: "DOWN", consecutive_failures: 3, last_status_code: 503 });
  const opened = await findNotificationByIncidentEvent(db, active!.id, "OPENED", "EMAIL");
  expect(opened).toMatchObject({ recipient: ownerEmail, status: "PENDING", attempts: 0 });
  expect(opened!.template_data).toEqual({
    monitorId: monitor.id, monitorName: "Homepage", endpointOrigin: "https://example.test", httpStatus: 503,
    startedAt: active!.started_at.toISOString(), detectedAt: active!.detected_at.toISOString(), resolvedAt: null,
    failureReason: "UNEXPECTED_STATUS",
  });
  expect(JSON.stringify(opened!.template_data)).not.toMatch(/private|token|secret/);
  const openedEvent = notificationOutboxEvent(INCIDENT_OPENED, active!.id, opened!.id);
  expect(await outboxEvents()).toEqual([openedEvent]);

  expect(await record(104, failure)).toBe("stored");
  const { rows } = await db.query(
    `SELECT i.started_at = $2::timestamptz AS first_failure,
            i.started_at = s.failure_streak_started_at AS matches_streak
     FROM incidents AS i JOIN monitor_states AS s USING (monitor_id) WHERE i.monitor_id = $1`,
    [monitor.id, slot(101)],
  );
  expect(rows).toEqual([{ first_failure: true, matches_streak: true }]);

  expect(await record(105)).toBe("stored");
  expect(await liveState()).toMatchObject({ status: "DOWN", consecutive_successes: 1, failure_streak_started_at: null });
  expect(await findActiveIncident(db, monitor.id)).toEqual(active);
  expect(await outboxEvents()).toEqual([openedEvent]);
  const updatedEmail = "new-owner-email@example.test";
  await db.query("UPDATE users SET email = $1 WHERE id = $2", [updatedEmail, monitor.user_id]);
  expect(await record(106)).toBe("stored");
  expect(await record(106)).toBe("duplicate");
  expect(await liveState()).toMatchObject({ status: "UP", consecutive_successes: 2, consecutive_failures: 0 });
  expect(await findActiveIncident(db, monitor.id)).toBeNull();
  const [resolved] = await incidents();
  expect(resolved).toMatchObject({ id: active!.id, resolution_reason: "RECOVERED", resolved_at: expect.any(Date) });
  const recovered = await findNotificationByIncidentEvent(db, resolved.id, "RESOLVED", "EMAIL");
  expect(recovered).toMatchObject({ recipient: updatedEmail, status: "PENDING", attempts: 0 });
  expect(recovered!.template_data).toEqual({
    monitorId: monitor.id, monitorName: "Homepage", startedAt: resolved.started_at.toISOString(), detectedAt: resolved.detected_at.toISOString(),
    resolvedAt: resolved.resolved_at!.toISOString(),
  });
  expect(await record(107)).toBe("stored");
  expect(await incidents()).toEqual([resolved]);
  expect(await findNotificationByIncidentEvent(db, resolved.id, "OPENED", "EMAIL")).toEqual(opened);
  expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(2);
  const events = await outboxEvents();
  expect(events).toHaveLength(2);
  expect(events).toEqual(expect.arrayContaining([
    openedEvent, notificationOutboxEvent(INCIDENT_RESOLVED, resolved.id, recovered!.id),
  ]));
});

test("an interrupted failure or recovery streak starts counting again", async () => {
  await record(1, failure);
  await record(2, failure);
  await record(3);
  expect(await liveState()).toMatchObject({ status: "UP", consecutive_failures: 0, failure_streak_started_at: null });
  await record(4, failure);
  await record(5, failure);
  expect(await findActiveIncident(db, monitor.id)).toBeNull();
  await record(6, failure);
  const active = await findActiveIncident(db, monitor.id);
  expect(active).not.toBeNull();
  expect((await db.query("SELECT started_at = $2::timestamptz AS exact FROM incidents WHERE monitor_id = $1",
    [monitor.id, slot(4)])).rows).toEqual([{ exact: true }]);

  await record(7);
  await record(8, failure);
  expect(await liveState()).toMatchObject({ status: "DOWN", consecutive_successes: 0, consecutive_failures: 1 });
  expect((await db.query("SELECT failure_streak_started_at = $2::timestamptz AS exact FROM monitor_states WHERE monitor_id = $1",
    [monitor.id, slot(8)])).rows).toEqual([{ exact: true }]);
  await record(9);
  expect(await liveState()).toMatchObject({ status: "DOWN", consecutive_successes: 1, failure_streak_started_at: null });
  expect(await findActiveIncident(db, monitor.id)).toEqual(active);
  await record(10);
  expect(await liveState()).toMatchObject({ status: "UP", consecutive_successes: 2 });
  expect(await incidents()).toEqual([expect.objectContaining({ id: active!.id, resolution_reason: "RECOVERED" })]);
});

test("keeps late results in history and compares check slots at PostgreSQL microsecond precision", async () => {
  await db.query("UPDATE monitors SET failure_threshold = 1 WHERE id = $1", [monitor.id]);
  expect(await record(123_456)).toBe("stored");
  const accepted = await liveState();

  expect(await record(123_455, failure)).toBe("historical");
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(123_455))).toMatchObject({ is_success: false });
  expect(await record(123_456, failure)).toBe("duplicate");
  expect(await liveState()).toEqual(accepted);
  expect(await incidents()).toEqual([]);

  expect(await record(123_457, failure)).toBe("stored");
  expect(await liveState()).toMatchObject({ status: "DOWN", consecutive_failures: 1 });
  expect(await findActiveIncident(db, monitor.id)).not.toBeNull();
});

test("accepts an equal-slot check into history when the watermark exists without a check row", async () => {
  await db.query(
    "UPDATE monitor_states SET status = 'UP', consecutive_successes = 7, last_processed_at = $2 WHERE monitor_id = $1",
    [monitor.id, slot(125_456)],
  );
  const before = await liveState();
  expect(await record(125_456, failure)).toBe("historical");
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(125_456))).toMatchObject({ is_success: false });
  expect(await liveState()).toEqual(before);
  expect(await incidents()).toEqual([]);
});

test("concurrent failures opening the same outage produce one incident", async () => {
  await record(1, failure);
  await record(2, failure);
  const outcomes = await Promise.all([record(3, failure), record(4, failure)]);
  expect(outcomes).toContain("stored");
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(3))).not.toBeNull();
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(4))).not.toBeNull();
  expect((await db.query("SELECT status, last_processed_at = $2::timestamptz AS exact FROM monitor_states WHERE monitor_id = $1",
    [monitor.id, slot(4)])).rows).toEqual([{ status: "DOWN", exact: true }]);
  expect(await incidents()).toEqual([expect.objectContaining({ failure_reason: "TIMEOUT", resolved_at: null })]);
});

test.each(["incidents", "monitor_states", "notifications", "outbox_events"] as const)(
  "rolls back the entire opening when a write to %s fails",
  async (table) => {
    await db.query("UPDATE monitors SET failure_threshold = 1 WHERE id = $1", [monitor.id]);
    const before = await liveState();
    await db.query(`ALTER TABLE ${table} ADD CONSTRAINT reject_result CHECK (false) NOT VALID`);
    try {
      await expect(record(1, failure)).rejects.toMatchObject({ code: "23514", constraint: "reject_result" });
      expect(await liveState()).toEqual(before);
      expect(await findMonitorCheckBySlot(db, monitor.id, slot(1))).toBeNull();
      expect(await incidents()).toEqual([]);
      expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(0);
      expect(await outboxEvents()).toEqual([]);
    } finally {
      await db.query(`ALTER TABLE ${table} DROP CONSTRAINT reject_result`);
    }
    expect(await record(1, failure)).toBe("stored");
    expect(await liveState()).toMatchObject({ status: "DOWN", consecutive_failures: 1 });
    expect(await incidents()).toHaveLength(1);
    expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(1);
    expect(await outboxEvents()).toHaveLength(1);
  },
);

test.each(["notifications", "outbox_events"] as const)("rolls back recovery when a write to %s fails", async (table) => {
  await db.query("UPDATE monitors SET failure_threshold = 1, recovery_threshold = 1 WHERE id = $1", [monitor.id]);
  expect(await record(1, failure)).toBe("stored");
  const active = await findActiveIncident(db, monitor.id);
  const before = await liveState();
  const events = await outboxEvents();
  await db.query(`ALTER TABLE ${table} ADD CONSTRAINT reject_recovery CHECK (false) NOT VALID`);
  try {
    await expect(record(2)).rejects.toMatchObject({ code: "23514", constraint: "reject_recovery" });
    expect(await findMonitorCheckBySlot(db, monitor.id, slot(2))).toBeNull();
    expect(await liveState()).toEqual(before);
    expect(await findActiveIncident(db, monitor.id)).toEqual(active);
    expect(await findNotificationByIncidentEvent(db, active!.id, "RESOLVED", "EMAIL")).toBeNull();
    expect(await outboxEvents()).toEqual(events);
  } finally {
    await db.query(`ALTER TABLE ${table} DROP CONSTRAINT reject_recovery`);
  }
  expect(await record(2)).toBe("stored");
  expect(await findNotificationByIncidentEvent(db, active!.id, "RESOLVED", "EMAIL")).not.toBeNull();
  expect(await outboxEvents()).toHaveLength(2);
});

test.each([
  ["CONFIGURATION_CHANGED", () => updateMonitor(db, monitor.user_id, monitor.id, { method: "HEAD" })],
  ["MONITOR_RESUMED", async () => {
    await pauseMonitor(db, monitor.user_id, monitor.id);
    await resumeMonitor(db, monitor.user_id, monitor.id);
  }],
  ["MONITOR_DELETED", () => deleteMonitor(db, monitor.user_id, monitor.id)],
] as const)("an administrative closure with %s creates no recovery notification", async (reason, close) => {
  await db.query("UPDATE monitors SET failure_threshold = 1 WHERE id = $1", [monitor.id]);
  expect(await record(1, failure)).toBe("stored");
  const [active] = await incidents();
  const events = await outboxEvents();

  await close();

  expect(await incidents()).toEqual([expect.objectContaining({ id: active.id, resolution_reason: reason })]);
  expect(await findNotificationByIncidentEvent(db, active.id, "RESOLVED", "EMAIL")).toBeNull();
  expect(await outboxEvents()).toEqual(events);
});

test("an unexpected active incident conflict rolls back the check and health update", async () => {
  await db.query("UPDATE monitors SET failure_threshold = 1 WHERE id = $1", [monitor.id]);
  await withTransaction(db, (client) => createIncident(client, {
    monitor_id: monitor.id, config_version: monitor.config_version, failure_reason: "DNS_ERROR", started_at: slot(1),
  }));
  const active = await findActiveIncident(db, monitor.id);
  const before = await liveState();
  await expect(record(2, failure)).rejects.toThrow("Cannot open a second active incident");
  expect(await findActiveIncident(db, monitor.id)).toEqual(active);
  expect(await liveState()).toEqual(before);
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(2))).toBeNull();
});

test("a missing active incident during recovery rolls back the check and health update", async () => {
  await db.query("UPDATE monitor_states SET status = 'DOWN', consecutive_successes = 1 WHERE monitor_id = $1", [monitor.id]);
  const before = await liveState();
  await expect(record(1)).rejects.toThrow("Cannot recover a monitor without an active incident");
  expect(await liveState()).toEqual(before);
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(1))).toBeNull();
  expect(await incidents()).toEqual([]);
});
