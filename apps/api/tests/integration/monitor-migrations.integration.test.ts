import { expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const { db, migrate } = createIntegrationContext();

async function insertUser(): Promise<string> {
  const { rows: [user] } = await db.query<{ id: string }>(
    "INSERT INTO users (name, email) VALUES ('Monitor Owner', 'monitor-owner@example.test') RETURNING id",
  );
  return user.id;
}

async function insertMonitor(userId: string) {
  const { rows: [monitor] } = await db.query<{ id: string }>(
    `INSERT INTO monitors (user_id, name, url, next_check_at)
     VALUES ($1, 'Homepage', 'https://example.test/', NOW()) RETURNING *`,
    [userId],
  );
  return monitor;
}

test("creates monitors and states with database-generated defaults", async () => {
  const userId = await insertUser();
  const monitor = await insertMonitor(userId);
  expect(monitor).toMatchObject({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    user_id: userId,
    name: "Homepage",
    url: "https://example.test/",
    method: "GET",
    interval_seconds: 60,
    timeout_ms: 5000,
    expected_status: 200,
    failure_threshold: 3,
    recovery_threshold: 2,
    is_active: true,
    next_check_at: expect.any(Date),
    config_version: 1,
    deleted_at: null,
    created_at: expect.any(Date),
    updated_at: expect.any(Date),
  });

  const { rows: [state] } = await db.query(
    "INSERT INTO monitor_states (monitor_id) VALUES ($1) RETURNING *",
    [monitor.id],
  );
  expect(state).toEqual({
    monitor_id: monitor.id,
    status: "UNKNOWN",
    consecutive_failures: 0,
    consecutive_successes: 0,
    last_response_time_ms: null,
    last_status_code: null,
    last_processed_at: null,
    last_checked_at: null,
    updated_at: expect.any(Date),
  });
});

test("enforces ownership, one state per monitor and cascading deletes", async () => {
  const { rows: [missing] } = await db.query<{ id: string }>("SELECT gen_random_uuid() AS id");
  await expect(insertMonitor(missing.id)).rejects.toMatchObject({ code: "23503" });

  const insertState = "INSERT INTO monitor_states (monitor_id) VALUES ($1)";
  await expect(db.query(insertState, [missing.id])).rejects.toMatchObject({ code: "23503" });

  const userId = await insertUser();
  const firstMonitor = await insertMonitor(userId);
  const secondMonitor = await insertMonitor(userId);
  await db.query(insertState, [firstMonitor.id]);
  await db.query(insertState, [secondMonitor.id]);
  await expect(db.query(insertState, [secondMonitor.id])).rejects.toMatchObject({ code: "23505" });

  await db.query("DELETE FROM monitors WHERE id = $1", [firstMonitor.id]);
  expect((await db.query("SELECT monitor_id FROM monitor_states")).rows).toEqual([
    { monitor_id: secondMonitor.id },
  ]);

  await db.query("DELETE FROM users WHERE id = $1", [userId]);
  expect((await db.query("SELECT id FROM monitors")).rowCount).toBe(0);
  expect((await db.query("SELECT monitor_id FROM monitor_states")).rowCount).toBe(0);
});

test("rejects invalid monitor settings and state values", async () => {
  const { id } = await insertMonitor(await insertUser());
  const invalidSettings = [
    ["method", "POST"],
    ["interval_seconds", 29],
    ["interval_seconds", 86401],
    ["timeout_ms", 99],
    ["timeout_ms", 15001],
    ["expected_status", 99],
    ["expected_status", 600],
    ["failure_threshold", 0],
    ["failure_threshold", 21],
    ["recovery_threshold", 0],
    ["recovery_threshold", 21],
    ["config_version", 0],
    ["deleted_at", new Date()],
  ] as const;
  for (const [column, value] of invalidSettings) {
    await expect(db.query(`UPDATE monitors SET ${column} = $1 WHERE id = $2`, [value, id]), column)
      .rejects.toMatchObject({ code: "23514" });
  }
  await db.query("UPDATE monitors SET method = 'HEAD', is_active = false, deleted_at = NOW() WHERE id = $1", [id]);

  await db.query("INSERT INTO monitor_states (monitor_id) VALUES ($1)", [id]);
  const invalidStates = [
    ["status", "PENDING"],
    ["consecutive_failures", -1],
    ["consecutive_successes", -1],
    ["last_response_time_ms", -1],
    ["last_status_code", 99],
    ["last_status_code", 600],
  ] as const;
  for (const [column, value] of invalidStates) {
    await expect(db.query(`UPDATE monitor_states SET ${column} = $1 WHERE monitor_id = $2`, [value, id]), column)
      .rejects.toMatchObject({ code: "23514" });
  }
});

test("creates the listing and partial scheduler indexes with the expected key order", async () => {
  const { rows } = await db.query<{ indexdef: string }>(
    "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'monitors'",
  );
  expect(rows.map(({ indexdef }) => indexdef)).toEqual(expect.arrayContaining([
    expect.stringMatching(/USING btree \(user_id, created_at\)$/),
    expect.stringMatching(/USING btree \(next_check_at, id\) WHERE \(is_active AND \(deleted_at IS NULL\)\)$/),
  ]));
});

test("rolls back dependent tables first and reapplies both migrations", async () => {
  const userId = await insertUser();
  const rollback = await migrate("down", 2);
  expect(rollback.map(({ name }) => name)).toEqual(["006_create_monitor_states", "005_create_monitors"]);
  const tables = "SELECT to_regclass('monitors') AS monitors, to_regclass('monitor_states') AS monitor_states";
  expect((await db.query(tables)).rows).toEqual([{ monitors: null, monitor_states: null }]);
  expect((await db.query("SELECT id FROM users")).rows).toEqual([{ id: userId }]);

  const reapplied = await migrate("up");
  expect(reapplied.map(({ name }) => name)).toEqual(["005_create_monitors", "006_create_monitor_states"]);
  expect((await db.query(tables)).rows).toEqual([{ monitors: "monitors", monitor_states: "monitor_states" }]);
});
