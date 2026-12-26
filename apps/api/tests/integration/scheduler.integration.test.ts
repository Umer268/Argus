import {
  createDatabasePool,
  createUser,
  findDueMonitorsForUpdate,
  insertOutboxEvent,
  withTransaction,
  type Monitor,
  type OutboxEvent,
} from "@argus/database";
import { beforeEach, expect, test } from "vitest";
import { runSchedulerCycle, runSchedulerTick } from "../../../scheduler/src/scheduler.service.js";
import { createIntegrationContext } from "./setup.js";

const { db, databaseUrl, schema } = createIntegrationContext();
let ownerId: string;

beforeEach(async () => {
  const owner = await createUser(db, { name: "Scheduler Owner", email: "scheduler-owner@example.test" });
  ownerId = owner.id;
});

async function insertMonitor({
  offsetSeconds = -10, intervalSeconds = 120, active = true, deleted = false, configVersion = 1, microseconds = 0,
} = {}): Promise<Monitor> {
  const { rows: [monitor] } = await db.query<Monitor>(
    `INSERT INTO monitors (user_id, name, url, next_check_at, interval_seconds, is_active, deleted_at, config_version)
     VALUES ($1, 'Homepage', 'https://example.test/private',
       date_trunc('second', transaction_timestamp()) + $2 * INTERVAL '1 second' + $7 * INTERVAL '1 microsecond',
       $3, $4, CASE WHEN $5::boolean THEN transaction_timestamp() END, $6)
     RETURNING *`,
    [ownerId, offsetSeconds, intervalSeconds, active, deleted, configVersion, microseconds],
  );
  return monitor;
}

async function readMonitor(id: string): Promise<Monitor> {
  const { rows: [monitor] } = await db.query<Monitor>("SELECT * FROM monitors WHERE id = $1", [id]);
  return monitor;
}

async function outboxEvents(): Promise<OutboxEvent[]> {
  return (await db.query<OutboxEvent>("SELECT * FROM outbox_events")).rows;
}

test("schedules due monitors and preserves configuration versions while ignoring ineligible monitors", async () => {
  const due = await insertMonitor({ configVersion: 7 });
  const future = await insertMonitor({ offsetSeconds: 3600 });
  const paused = await insertMonitor({ active: false });
  const deleted = await insertMonitor({ active: false, deleted: true });

  expect(await runSchedulerTick(db, 100)).toBe(1);
  const scheduledAt = due.next_check_at.toISOString();
  expect(await outboxEvents()).toEqual([expect.objectContaining({
    event_type: "CHECK_SCHEDULED",
    deduplication_key: `${due.id}:${scheduledAt}`,
    payload: { monitorId: due.id, scheduledAt, configVersion: 7 },
  })]);
  expect(await readMonitor(due.id)).toEqual({
    ...due,
    next_check_at: new Date(due.next_check_at.getTime() + due.interval_seconds * 1000),
  });
  for (const monitor of [future, paused, deleted]) {
    expect(await readMonitor(monitor.id)).toEqual(monitor);
  }
});

test("coalesces missed checks into the latest due slot and preserves sub-millisecond cadence", async () => {
  const due = await insertMonitor({ offsetSeconds: -390, microseconds: 123_456 });
  const intervalMs = due.interval_seconds * 1000;
  const latestSlot = new Date(due.next_check_at.getTime() + 3 * intervalMs);
  const nextSlot = new Date(due.next_check_at.getTime() + 4 * intervalMs);

  expect(await runSchedulerTick(db, 100)).toBe(1);
  const [event] = await outboxEvents();
  expect(event.payload).toEqual({
    monitorId: due.id, scheduledAt: latestSlot.toISOString().replace(/Z$/, "456Z"), configVersion: 1,
  });
  const { rows: [stored] } = await db.query<{ exact: boolean }>(
    "SELECT next_check_at = $2::timestamptz + INTERVAL '456 microseconds' AS exact FROM monitors WHERE id = $1",
    [due.id, nextSlot],
  );
  expect(stored.exact).toBe(true);
  expect(await runSchedulerTick(db, 100)).toBe(0);
  expect(await outboxEvents()).toEqual([event]);
});

test("uses a consistent PostgreSQL cutoff throughout the transaction", async () => {
  const due = await insertMonitor();
  const future = await insertMonitor({ offsetSeconds: 3600 });
  await withTransaction(db, async (client) => {
    await client.query("UPDATE monitors SET next_check_at = transaction_timestamp() + INTERVAL '1 microsecond' WHERE id = $1", [future.id]);
    expect((await findDueMonitorsForUpdate(client, 100)).map(({ id }) => id)).toEqual([due.id]);
  });
  expect(await runSchedulerTick(db, 100)).toBe(2);
});

test("enforces the batch limit in next-check and ID order", async () => {
  const oldest = await insertMonitor({ offsetSeconds: -80 });
  const firstTie = await insertMonitor({ offsetSeconds: -60 });
  const secondTie = await insertMonitor({ offsetSeconds: -60 });
  const latest = await insertMonitor();
  await db.query("UPDATE monitors SET next_check_at = $2 WHERE id = $1", [secondTie.id, firstTie.next_check_at]);
  const [earlierId, laterId] = [firstTie.id, secondTie.id].sort();

  expect(await runSchedulerTick(db, 2)).toBe(2);
  expect((await outboxEvents()).map(({ deduplication_key }) => deduplication_key.split(":", 1)[0]).sort())
    .toEqual([oldest.id, earlierId].sort());
  expect((await readMonitor(laterId)).next_check_at).toEqual(firstTie.next_check_at);
  expect((await readMonitor(latest.id)).next_check_at).toEqual(latest.next_check_at);

  expect(await runSchedulerTick(db, 2)).toBe(2);
  expect(await outboxEvents()).toHaveLength(4);
  expect(await runSchedulerTick(db, 2)).toBe(0);
});

test("concurrent schedulers claim disjoint monitors and skip locks held by other transactions", async () => {
  const locked = await insertMonitor({ offsetSeconds: -30 });
  const pending = await Promise.all(Array.from({ length: 6 }, () => insertMonitor()));
  const otherPool = createDatabasePool(databaseUrl, { max: 1, options: "-c search_path=" + schema });
  try {
    await withTransaction(db, async (client) => {
      await client.query("SELECT id FROM monitors WHERE id = $1 FOR UPDATE", [locked.id]);
      expect(await Promise.all([runSchedulerTick(db, 3), runSchedulerTick(otherPool, 3)])).toEqual([3, 3]);
      expect((await outboxEvents()).map(({ deduplication_key }) => deduplication_key.split(":", 1)[0]).sort())
        .toEqual(pending.map(({ id }) => id).sort());
    });
    expect(await runSchedulerTick(otherPool, 3)).toBe(1);
    expect(await runSchedulerTick(db, 3)).toBe(0);
    expect(await outboxEvents()).toHaveLength(7);
  } finally {
    await otherPool.end();
  }
});

test("rolls back schedule advancement across the batch when a later outbox insert fails", async () => {
  const first = await insertMonitor({ offsetSeconds: -40 });
  const second = await insertMonitor({ configVersion: 2 });
  await db.query("ALTER TABLE outbox_events ADD CONSTRAINT reject_scheduled_event CHECK (payload->>'configVersion' <> '2') NOT VALID");
  try {
    await expect(runSchedulerTick(db, 100)).rejects.toMatchObject({ code: "23514", constraint: "reject_scheduled_event" });
    expect(await readMonitor(first.id)).toEqual(first);
    expect(await readMonitor(second.id)).toEqual(second);
    expect(await outboxEvents()).toEqual([]);
  } finally {
    await db.query("ALTER TABLE outbox_events DROP CONSTRAINT reject_scheduled_event");
  }
  expect(await runSchedulerTick(db, 100)).toBe(2);
});

test("rolls back outbox insertion across the batch when a later schedule update fails", async () => {
  const first = await insertMonitor({ offsetSeconds: -40 });
  const second = await insertMonitor({ configVersion: 2 });
  await db.query("ALTER TABLE monitors ADD CONSTRAINT reject_schedule_update CHECK (config_version <> 2) NOT VALID");
  try {
    await expect(runSchedulerTick(db, 100)).rejects.toMatchObject({ code: "23514", constraint: "reject_schedule_update" });
    expect(await readMonitor(first.id)).toEqual(first);
    expect(await readMonitor(second.id)).toEqual(second);
    expect(await outboxEvents()).toEqual([]);
  } finally {
    await db.query("ALTER TABLE monitors DROP CONSTRAINT reject_schedule_update");
  }
  expect(await runSchedulerTick(db, 100)).toBe(2);
});

test("caps backlog cycles and skips new transactions once interrupted", async () => {
  for (let i = 0; i < 11; i++) await insertMonitor();
  expect(await runSchedulerCycle(db, 2)).toBe(8);
  expect(await runSchedulerCycle(db, 2, AbortSignal.abort())).toBe(0);
  expect(await outboxEvents()).toHaveLength(8);
  expect(await runSchedulerCycle(db, 2)).toBe(3);
  expect(await outboxEvents()).toHaveLength(11);
});

test("rolls back the batch when a conflicting slot contains different data", async () => {
  const due = await insertMonitor({ offsetSeconds: -20 });
  const conflict = await insertMonitor();
  const scheduledAt = conflict.next_check_at.toISOString();
  await withTransaction(db, (client) => insertOutboxEvent(client, {
    event_type: "CHECK_SCHEDULED",
    deduplication_key: `${conflict.id}:${scheduledAt}`,
    payload: { monitorId: conflict.id, scheduledAt, configVersion: 2 },
  }));
  await expect(runSchedulerTick(db, 100)).rejects.toThrow("different payload");
  expect(await readMonitor(due.id)).toEqual(due);
  expect(await readMonitor(conflict.id)).toEqual(conflict);
  expect(await outboxEvents()).toHaveLength(1);
});

test("advances the schedule when the slot already has an identical event", async () => {
  const monitor = await insertMonitor();
  const scheduledAt = monitor.next_check_at.toISOString();
  const original = await withTransaction(db, (client) => insertOutboxEvent(client, {
    event_type: "CHECK_SCHEDULED",
    deduplication_key: `${monitor.id}:${scheduledAt}`,
    payload: { monitorId: monitor.id, scheduledAt, configVersion: monitor.config_version },
  }));

  expect(await runSchedulerTick(db, 100)).toBe(1);
  expect(await runSchedulerTick(db, 100)).toBe(0);
  expect(await outboxEvents()).toEqual([original]);
  expect((await readMonitor(monitor.id)).next_check_at.getTime())
    .toBe(monitor.next_check_at.getTime() + monitor.interval_seconds * 1000);
});
