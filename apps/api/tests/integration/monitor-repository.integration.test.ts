import { randomUUID } from "node:crypto";
import {
  createMonitorWithState,
  createUser,
  findMonitorById,
  findMonitorState,
  listMonitorsByUser,
  lockMonitorState,
  setMonitorActive,
  softDeleteMonitor,
  updateMonitorConfig,
  withTransaction,
} from "@argus/database";
import { expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const { db } = createIntegrationContext();
const monitorInput = { name: "Homepage", url: "https://example.test/" };
const oldTimestamp = new Date("2000-01-01T00:00:00Z");

function createOwner(email = "monitor-owner@example.test") {
  return createUser(db, { name: "Monitor Owner", email });
}

test("creates a monitor and state together with the database clock", async () => {
  const owner = await createOwner();
  const monitor = await createMonitorWithState(db, owner.id, {
    ...monitorInput, interval_seconds: 120, method: "HEAD",
  });

  expect(monitor).toMatchObject({
    ...monitorInput,
    user_id: owner.id,
    method: "HEAD",
    interval_seconds: 120,
    timeout_ms: 5000,
    expected_status: 200,
    failure_threshold: 3,
    recovery_threshold: 2,
    is_active: true,
    config_version: 1,
    deleted_at: null,
  });
  expect(monitor.next_check_at.getTime() - monitor.created_at.getTime()).toBe(120_000);
  expect(monitor.state).toEqual({
    monitor_id: monitor.id,
    status: "UNKNOWN",
    consecutive_failures: 0,
    consecutive_successes: 0,
    failure_streak_started_at: null,
    last_response_time_ms: null,
    last_status_code: null,
    last_processed_at: null,
    last_checked_at: null,
    updated_at: monitor.created_at,
  });
  expect(await findMonitorById(db, owner.id, monitor.id)).toEqual(monitor);
  expect(await listMonitorsByUser(db, owner.id)).toEqual([monitor]);
});

test("rolls back monitor creation if inserting state fails", async () => {
  const owner = await createOwner();
  await db.query("ALTER TABLE monitor_states ADD CONSTRAINT reject_initial_state CHECK (false) NOT VALID");
  try {
    await expect(createMonitorWithState(db, owner.id, monitorInput)).rejects.toMatchObject({
      code: "23514", constraint: "reject_initial_state",
    });
    expect((await db.query("SELECT id FROM monitors")).rowCount).toBe(0);
    expect((await db.query("SELECT monitor_id FROM monitor_states")).rowCount).toBe(0);
  } finally {
    await db.query("ALTER TABLE monitor_states DROP CONSTRAINT reject_initial_state");
  }
});

test("scopes monitor reads and mutations to the owner", async () => {
  const owner = await createOwner();
  const otherUser = await createOwner("other-owner@example.test");
  const monitor = await createMonitorWithState(db, owner.id, monitorInput);
  expect(await findMonitorById(db, owner.id, randomUUID())).toBeNull();
  expect(await findMonitorById(db, otherUser.id, monitor.id)).toBeNull();
  expect(await listMonitorsByUser(db, otherUser.id)).toEqual([]);
  expect(await updateMonitorConfig(db, otherUser.id, monitor.id, { method: "HEAD" })).toBeNull();
  expect(await setMonitorActive(db, otherUser.id, monitor.id, false)).toBeNull();
  expect(await softDeleteMonitor(db, otherUser.id, monitor.id)).toBe(false);
  expect(await findMonitorById(db, owner.id, monitor.id)).toEqual(monitor);
});

test("paginates by descending creation time and ID with default and maximum limits", async () => {
  const owner = await createOwner();
  const { rows } = await db.query<{ id: string; created_at: Date }>(
    `INSERT INTO monitors (user_id, name, url, next_check_at, created_at)
     SELECT $1, $2, $3, NOW(), NOW() - (position % 2) * INTERVAL '1 minute'
     FROM generate_series(1, 105) AS position
     RETURNING id, created_at`,
    [owner.id, monitorInput.name, monitorInput.url],
  );
  const ids = rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id.localeCompare(a.id))
    .map(({ id }) => id);

  const defaultPage = await listMonitorsByUser(db, owner.id);
  expect(defaultPage.map(({ id }) => id)).toEqual(ids.slice(0, 20));
  expect(defaultPage[0].state).toBeNull();
  expect(await findMonitorById(db, owner.id, ids[0])).toMatchObject({ id: ids[0], state: null });
  expect((await listMonitorsByUser(db, owner.id, { limit: 3, offset: 20 })).map(({ id }) => id))
    .toEqual(ids.slice(20, 23));
  expect((await listMonitorsByUser(db, owner.id, { limit: 500 })).map(({ id }) => id)).toEqual(ids.slice(0, 100));
  expect(await listMonitorsByUser(db, owner.id, { offset: 105 })).toEqual([]);
});

test("updates only allowed configuration and versions actual execution changes", async () => {
  const owner = await createOwner();
  const monitor = await createMonitorWithState(db, owner.id, monitorInput);
  await db.query("UPDATE monitors SET updated_at = $2, next_check_at = $2 WHERE id = $1", [monitor.id, oldTimestamp]);
  expect(await updateMonitorConfig(db, owner.id, monitor.id, { timeout_ms: undefined })).toMatchObject({
    updated_at: oldTimestamp,
    config_version: 1,
  });

  const rename = { name: "Renamed homepage", is_active: false, config_version: 99 };
  const renamed = await updateMonitorConfig(db, owner.id, monitor.id, rename);
  expect(renamed).toMatchObject({
    name: rename.name,
    url: monitor.url,
    is_active: true,
    config_version: 1,
    next_check_at: oldTimestamp,
  });
  expect(renamed!.updated_at.getTime()).toBeGreaterThan(oldTimestamp.getTime());

  const settings = {
    url: "https://example.test/renamed",
    method: "HEAD",
    timeout_ms: 3000,
    expected_status: 204,
    failure_threshold: 4,
    recovery_threshold: 5,
  } as const;
  expect(await updateMonitorConfig(db, owner.id, monitor.id, settings)).toMatchObject({
    ...settings, config_version: 2, next_check_at: oldTimestamp,
  });
  expect(await updateMonitorConfig(db, owner.id, monitor.id, settings)).toMatchObject({ config_version: 2 });

  const rescheduled = await updateMonitorConfig(db, owner.id, monitor.id, { interval_seconds: 90 });
  expect(rescheduled).toMatchObject({ interval_seconds: 90, config_version: 3 });
  expect(rescheduled!.next_check_at.getTime() - rescheduled!.updated_at.getTime()).toBe(90_000);
  expect(await updateMonitorConfig(db, owner.id, monitor.id, { interval_seconds: 90 })).toMatchObject({
    config_version: 3, next_check_at: rescheduled!.next_check_at,
  });
  expect(await findMonitorState(db, monitor.id)).toEqual(monitor.state);
});

test("preserves concurrent partial configuration changes and increments each version", async () => {
  const owner = await createOwner();
  const monitor = await createMonitorWithState(db, owner.id, monitorInput);
  await Promise.all([
    updateMonitorConfig(db, owner.id, monitor.id, { timeout_ms: 4000 }),
    updateMonitorConfig(db, owner.id, monitor.id, { recovery_threshold: 4 }),
  ]);
  expect(await findMonitorById(db, owner.id, monitor.id)).toMatchObject({
    timeout_ms: 4000, recovery_threshold: 4, config_version: 3,
  });
});

test("pauses and resumes idempotently and reschedules only on resume", async () => {
  const owner = await createOwner();
  const monitor = await createMonitorWithState(db, owner.id, monitorInput);
  expect(await setMonitorActive(db, owner.id, monitor.id, true)).toMatchObject({
    config_version: 1, next_check_at: monitor.next_check_at, updated_at: monitor.updated_at,
  });

  const paused = await setMonitorActive(db, owner.id, monitor.id, false);
  expect(paused).toMatchObject({ is_active: false, config_version: 2, next_check_at: monitor.next_check_at });
  expect(await setMonitorActive(db, owner.id, monitor.id, false)).toEqual(paused);
  expect(await findMonitorById(db, owner.id, monitor.id)).toMatchObject({ is_active: false });

  await db.query("UPDATE monitors SET next_check_at = $2 WHERE id = $1", [monitor.id, oldTimestamp]);
  const resumed = await setMonitorActive(db, owner.id, monitor.id, true);
  expect(resumed).toMatchObject({ is_active: true, config_version: 3 });
  expect(resumed!.next_check_at.getTime() - resumed!.updated_at.getTime()).toBe(60_000);
  expect(await setMonitorActive(db, owner.id, monitor.id, true)).toEqual(resumed);
});

test("soft-deletes once, preserves state, and excludes the monitor from later operations", async () => {
  const owner = await createOwner();
  const monitor = await createMonitorWithState(db, owner.id, monitorInput);
  await db.query(
    `UPDATE monitor_states SET status = 'DOWN', consecutive_failures = 3,
       last_checked_at = $2, last_processed_at = $2, updated_at = $2 WHERE monitor_id = $1`,
    [monitor.id, oldTimestamp],
  );
  const checkedState = {
    ...monitor.state,
    status: "DOWN",
    consecutive_failures: 3,
    last_checked_at: oldTimestamp,
    last_processed_at: oldTimestamp,
    updated_at: oldTimestamp,
  };
  expect(await findMonitorById(db, owner.id, monitor.id)).toEqual({ ...monitor, state: checkedState });
  await db.query("UPDATE monitors SET updated_at = $2 WHERE id = $1", [monitor.id, oldTimestamp]);

  expect(await softDeleteMonitor(db, owner.id, monitor.id)).toBe(true);
  const selectDeleted = "SELECT is_active, config_version, deleted_at, updated_at FROM monitors WHERE id = $1";
  const deleted = (await db.query(selectDeleted, [monitor.id])).rows[0];
  expect(deleted).toMatchObject({ is_active: false, config_version: 2, deleted_at: expect.any(Date) });
  expect(deleted.updated_at).toEqual(deleted.deleted_at);
  expect(deleted.updated_at.getTime()).toBeGreaterThan(oldTimestamp.getTime());

  expect(await findMonitorById(db, owner.id, monitor.id)).toBeNull();
  expect(await listMonitorsByUser(db, owner.id)).toEqual([]);
  expect(await updateMonitorConfig(db, owner.id, monitor.id, { name: "Deleted" })).toBeNull();
  expect(await setMonitorActive(db, owner.id, monitor.id, true)).toBeNull();
  expect(await softDeleteMonitor(db, owner.id, monitor.id)).toBe(false);
  expect((await db.query(selectDeleted, [monitor.id])).rows[0]).toEqual(deleted);
  expect(await findMonitorState(db, monitor.id)).toEqual(checkedState);
});

test("reads state and holds an exclusive row lock until the transaction ends", async () => {
  const owner = await createOwner();
  const monitor = await createMonitorWithState(db, owner.id, monitorInput);
  const missingId = randomUUID();
  const competingQuery = "SELECT monitor_id FROM monitor_states WHERE monitor_id = $1 FOR UPDATE NOWAIT";

  expect(await findMonitorState(db, missingId)).toBeNull();
  await withTransaction(db, async (client) => {
    expect(await lockMonitorState(client, missingId)).toBeNull();
    expect(await lockMonitorState(client, monitor.id)).toEqual(monitor.state);
    expect(await findMonitorState(db, monitor.id)).toEqual(monitor.state);
    await expect(db.query(competingQuery, [monitor.id])).rejects.toMatchObject({ code: "55P03" });
  });
  expect((await db.query(competingQuery, [monitor.id])).rowCount).toBe(1);
});
