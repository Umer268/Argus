import { randomUUID } from "node:crypto";
import { createIncident, createUser, findActiveIncident, findMonitorState, withTransaction } from "@argus/database";
import type { Request, Response } from "express";
import { expect, test, vi } from "vitest";
import { createErrorMiddleware } from "../../src/middleware/error.middleware.js";
import { MonitorNotFoundError } from "../../src/modules/monitor/monitor.errors.js";
import {
  createMonitorSchema,
  listMonitorsQuerySchema,
  updateMonitorSchema,
} from "../../src/modules/monitor/monitor.schemas.js";
import {
  createMonitor,
  deleteMonitor,
  getMonitor,
  getMonitors,
  pauseMonitor,
  resumeMonitor,
  updateMonitor,
} from "../../src/modules/monitor/monitor.service.js";
import { createIntegrationContext } from "./setup.js";

const { db } = createIntegrationContext();
const monitorInput = { name: "Homepage", url: "https://example.test/" };
const recordedAt = new Date("2000-01-01T00:00:00Z");

function createOwner(email = "monitor-owner@example.test") {
  return createUser(db, { name: "Monitor Owner", email });
}

async function recordFailedCheck(monitorId: string) {
  await db.query(
    `UPDATE monitor_states SET status = 'DOWN', consecutive_failures = 3, consecutive_successes = 1,
       failure_streak_started_at = $2, last_response_time_ms = 125, last_status_code = 503,
       last_checked_at = $2, last_processed_at = $2, updated_at = $2 WHERE monitor_id = $1`,
    [monitorId, recordedAt],
  );
}

async function openFixtureIncident(monitorId: string, configVersion: number) {
  const result = await withTransaction(db, (client) => createIncident(client, {
    monitor_id: monitorId, config_version: configVersion, started_at: recordedAt, failure_reason: "UNEXPECTED_STATUS",
  }));
  if (result.status !== "created") throw new Error("Expected an active fixture incident");
  return result.incident;
}

test("creates a monitor with UNKNOWN state and the requested initial activation", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse({
    ...monitorInput, interval_seconds: 75, is_active: false,
  }));

  expect(monitor).toMatchObject({
    ...monitorInput, user_id: owner.id, config_version: 1, is_active: false,
    state: { monitor_id: monitor.id, status: "UNKNOWN", consecutive_failures: 0, consecutive_successes: 0 },
  });
  expect(monitor.next_check_at.getTime() - monitor.created_at.getTime()).toBe(75_000);
  expect(await getMonitor(db, owner.id, monitor.id)).toEqual(monitor);
});

test("retrieves paginated owner monitors together with their state", async () => {
  const owner = await createOwner();
  const other = await createOwner("other@example.test");
  const first = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  const second = await createMonitor(db, owner.id, createMonitorSchema.parse({ ...monitorInput, name: "Health" }));
  await createMonitor(db, other.id, createMonitorSchema.parse(monitorInput));
  await db.query("UPDATE monitors SET created_at = $2 WHERE id = $1", [first.id, recordedAt]);
  await recordFailedCheck(first.id);

  const firstPage = listMonitorsQuerySchema.parse({ limit: "1" });
  expect(await getMonitors(db, owner.id, firstPage)).toEqual([second]);
  const secondPage = listMonitorsQuerySchema.parse({ limit: "1", offset: "1" });
  const firstMonitor = await getMonitor(db, owner.id, first.id);
  expect(firstMonitor.state).toMatchObject({ status: "DOWN", last_status_code: 503, failure_streak_started_at: recordedAt });
  expect(await getMonitors(db, owner.id, secondPage)).toEqual([firstMonitor]);
});

async function expectUnavailable(ownerId: string, monitorId: string) {
  await expect(getMonitor(db, ownerId, monitorId)).rejects.toThrow(MonitorNotFoundError);
  await expect(updateMonitor(db, ownerId, monitorId, { method: "HEAD" })).rejects.toThrow(MonitorNotFoundError);
  await expect(pauseMonitor(db, ownerId, monitorId)).rejects.toThrow(MonitorNotFoundError);
  await expect(resumeMonitor(db, ownerId, monitorId)).rejects.toThrow(MonitorNotFoundError);
  await expect(deleteMonitor(db, ownerId, monitorId)).rejects.toThrow(MonitorNotFoundError);
}

test("treats foreign and nonexistent monitors as unavailable in every owner-scoped operation", async () => {
  const owner = await createOwner();
  const other = await createOwner("other@example.test");
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));

  await expectUnavailable(other.id, monitor.id);
  await expectUnavailable(owner.id, randomUUID());
  expect(await getMonitors(db, other.id, listMonitorsQuerySchema.parse({}))).toEqual([]);
  expect(await getMonitor(db, owner.id, monitor.id)).toEqual(monitor);
});

test("preserves health for name-only updates and unchanged execution settings", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  await recordFailedCheck(monitor.id);
  const incident = await openFixtureIncident(monitor.id, monitor.config_version);
  const before = await getMonitor(db, owner.id, monitor.id);

  const renamed = await updateMonitor(db, owner.id, monitor.id, updateMonitorSchema.parse({ name: " New name " }));
  expect(renamed).toMatchObject({ name: "New name", config_version: 1, next_check_at: before.next_check_at });
  expect(renamed.state).toEqual(before.state);

  const repeated = await updateMonitor(db, owner.id, monitor.id, { interval_seconds: before.interval_seconds });
  expect(repeated.config_version).toBe(1);
  expect(repeated.state).toEqual(before.state);
  expect(await findActiveIncident(db, monitor.id)).toEqual(incident);
});

test("execution changes increment the version and clear live measurements", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  await recordFailedCheck(monitor.id);

  const update = updateMonitorSchema.parse({ interval_seconds: 90, method: "HEAD", timeout_ms: 2000 });
  const updated = await updateMonitor(db, owner.id, monitor.id, update);
  expect(updated).toMatchObject({ ...update, config_version: 2 });
  expect(updated.next_check_at.getTime() - updated.updated_at.getTime()).toBe(90_000);
  expect(updated.state).toEqual({
    monitor_id: monitor.id,
    status: "UNKNOWN",
    consecutive_failures: 0,
    consecutive_successes: 0,
    failure_streak_started_at: null,
    last_response_time_ms: null,
    last_status_code: null,
    last_processed_at: null,
    last_checked_at: null,
    updated_at: expect.any(Date),
  });
  expect(await getMonitor(db, owner.id, monitor.id)).toEqual(updated);
});

test("pauses and resumes idempotently, resetting health only on a transition to active", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  await recordFailedCheck(monitor.id);
  const before = await getMonitor(db, owner.id, monitor.id);

  expect(await resumeMonitor(db, owner.id, monitor.id)).toEqual(before);
  const paused = await pauseMonitor(db, owner.id, monitor.id);
  expect(paused).toMatchObject({ is_active: false, config_version: 2, next_check_at: before.next_check_at });
  expect(paused.state).toEqual(before.state);
  expect(await pauseMonitor(db, owner.id, monitor.id)).toEqual(paused);

  const resumed = await resumeMonitor(db, owner.id, monitor.id);
  expect(resumed).toMatchObject({ is_active: true, config_version: 3 });
  expect(resumed.next_check_at.getTime() - resumed.updated_at.getTime()).toBe(60_000);
  expect(resumed.state).toEqual({
    ...before.state,
    status: "UNKNOWN",
    consecutive_failures: 0,
    consecutive_successes: 0,
    failure_streak_started_at: null,
    updated_at: expect.any(Date),
  });

  await recordFailedCheck(monitor.id);
  const checked = await getMonitor(db, owner.id, monitor.id);
  expect(await resumeMonitor(db, owner.id, monitor.id)).toEqual(checked);
});

test("soft deletion disables the monitor, preserves rows, and makes it unavailable", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  await recordFailedCheck(monitor.id);
  const before = await getMonitor(db, owner.id, monitor.id);

  await deleteMonitor(db, owner.id, monitor.id);
  await expectUnavailable(owner.id, monitor.id);
  expect(await getMonitors(db, owner.id, listMonitorsQuerySchema.parse({}))).toEqual([]);
  expect(await findMonitorState(db, monitor.id)).toEqual(before.state);
  const { rows } = await db.query("SELECT deleted_at, is_active, config_version FROM monitors WHERE id = $1", [monitor.id]);
  expect(rows).toEqual([{ deleted_at: expect.any(Date), is_active: false, config_version: 2 }]);
});

test("rolls back configuration and resumption when resetting state fails", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse({ ...monitorInput, is_active: false }));
  await recordFailedCheck(monitor.id);
  const incident = await openFixtureIncident(monitor.id, monitor.config_version);
  const before = await getMonitor(db, owner.id, monitor.id);
  await db.query("ALTER TABLE monitor_states ADD CONSTRAINT reject_reset CHECK (status <> 'UNKNOWN') NOT VALID");

  try {
    await expect(updateMonitor(db, owner.id, monitor.id, { interval_seconds: 90 })).rejects.toMatchObject({
      code: "23514", constraint: "reject_reset",
    });
    expect(await getMonitor(db, owner.id, monitor.id)).toEqual(before);
    expect(await findActiveIncident(db, monitor.id)).toEqual(incident);
    await expect(resumeMonitor(db, owner.id, monitor.id)).rejects.toMatchObject({
      code: "23514", constraint: "reject_reset",
    });
    expect(await getMonitor(db, owner.id, monitor.id)).toEqual(before);
  } finally {
    await db.query("ALTER TABLE monitor_states DROP CONSTRAINT reject_reset");
  }
});

test("rolls back a configuration change and deletion when closing the active incident fails", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  await recordFailedCheck(monitor.id);
  const incident = await openFixtureIncident(monitor.id, monitor.config_version);
  const before = await getMonitor(db, owner.id, monitor.id);
  await db.query("ALTER TABLE incidents ADD CONSTRAINT reject_closure CHECK (resolved_at IS NULL) NOT VALID");
  try {
    await expect(updateMonitor(db, owner.id, monitor.id, { interval_seconds: 90 }))
      .rejects.toMatchObject({ code: "23514", constraint: "reject_closure" });
    expect(await getMonitor(db, owner.id, monitor.id)).toEqual(before);
    await expect(deleteMonitor(db, owner.id, monitor.id)).rejects.toMatchObject({ code: "23514", constraint: "reject_closure" });
    expect(await getMonitor(db, owner.id, monitor.id)).toEqual(before);
    expect(await findActiveIncident(db, monitor.id)).toEqual(incident);
  } finally {
    await db.query("ALTER TABLE incidents DROP CONSTRAINT reject_closure");
  }
});

test("initializes absent live state when resetting a monitor", async () => {
  const owner = await createOwner();
  const monitor = await createMonitor(db, owner.id, createMonitorSchema.parse(monitorInput));
  await db.query("DELETE FROM monitor_states WHERE monitor_id = $1", [monitor.id]);

  const updated = await updateMonitor(db, owner.id, monitor.id, { timeout_ms: 2000 });
  expect(updated.state).toMatchObject({ monitor_id: monitor.id, status: "UNKNOWN", consecutive_failures: 0 });
  expect(await findMonitorState(db, monitor.id)).toEqual(updated.state);
});

test("maps the typed monitor error to a uniform HTTP 404", () => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const logger = { error: vi.fn() };
  const errorMiddleware = createErrorMiddleware(logger);

  errorMiddleware(new MonitorNotFoundError(), {} as Request, { status } as unknown as Response, vi.fn());

  expect(status).toHaveBeenCalledWith(404);
  expect(json).toHaveBeenCalledWith({ error: "monitor_not_found" });
  expect(logger.error).not.toHaveBeenCalled();
});
