import {
  claimOutboxEvents,
  failExhaustedEvents,
  insertOutboxEvent,
  markOutboxPublished,
  recordOutboxFailure,
  withTransaction,
  type OutboxEvent,
} from "@argus/database";
import { expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const { db, schema } = createIntegrationContext();
const claimOptions = { batchSize: 10, leaseDurationMs: 60_000, maxAttempts: 3 };
const failureOptions = { errorMessage: "Broker unavailable", retryDelayMs: 60_000, maxAttempts: 3, permanentFailure: false };

function eventInput(key: string) {
  return {
    event_type: "monitor.checked",
    deduplication_key: key,
    payload: { checkId: key, result: { status: 200, ok: true } },
  };
}

function insert(key: string) {
  return withTransaction(db, (client) => insertOutboxEvent(client, eventInput(key)));
}

async function readEvent(id: string) {
  const { rows: [event] } = await db.query<OutboxEvent>("SELECT * FROM outbox_events WHERE id = $1", [id]);
  return event;
}

async function databaseTime() {
  const { rows: [{ timestamp }] } = await db.query<{ timestamp: Date }>("SELECT clock_timestamp() AS timestamp");
  return timestamp.getTime();
}

async function expireClaims(...ids: string[]) {
  await db.query(
    "UPDATE outbox_events SET claim_expires_at = statement_timestamp() - INTERVAL '1 second' WHERE id = ANY($1)",
    [ids],
  );
}

test("inserts typed JSON with database defaults", async () => {
  const event = await insert("insert");
  expect(event).toEqual({
    ...eventInput("insert"),
    id: expect.any(String),
    created_at: expect.any(Date),
    next_attempt_at: expect.any(Date),
    attempts: 0,
    claim_token: null,
    claim_expires_at: null,
    last_error: null,
    published_at: null,
    failed_at: null,
  });
  expect(await readEvent(event.id)).toEqual(event);

  const arrayPayload = ["checked", null, 200];
  const arrayEvent = await withTransaction(db, (client) => insertOutboxEvent(client, {
    ...eventInput("array"), payload: arrayPayload,
  }));
  expect(arrayEvent.payload).toEqual(arrayPayload);
});

test("deduplicates concurrent inserts and compares JSON by value, scoped to event type", async () => {
  const input = eventInput("duplicate");
  const [first, second] = await Promise.all([
    insert("duplicate"),
    withTransaction(db, (client) => insertOutboxEvent(client, {
      ...input, payload: { result: { ok: true, status: 200 }, checkId: "duplicate" },
    })),
  ]);
  expect(first).toEqual(second);
  expect((await db.query("SELECT id FROM outbox_events")).rows).toEqual([{ id: first.id }]);

  const other = await withTransaction(db, (client) => insertOutboxEvent(client, {
    ...input, event_type: "monitor.recovered",
  }));
  expect(other.id).not.toBe(first.id);
});

test("returns the published row for an identical duplicate and rejects conflicting payloads", async () => {
  const event = await insert("conflict");
  const conflictingInput = { ...eventInput("conflict"), payload: { result: { ok: false } } };
  await expect(withTransaction(db, (client) => insertOutboxEvent(client, conflictingInput)))
    .rejects.toThrow("Outbox event identity already exists with a different payload");
  expect(await readEvent(event.id)).toEqual(event);

  const [claim] = await claimOutboxEvents(db, claimOptions);
  expect(await markOutboxPublished(db, event.id, claim.claim_token)).toBe(true);
  const published = await readEvent(event.id);
  expect(await insert("conflict")).toEqual(published);
  await expect(withTransaction(db, (client) => insertOutboxEvent(client, conflictingInput)))
    .rejects.toThrow("Outbox event identity already exists with a different payload");
  expect(await readEvent(event.id)).toEqual(published);
});

test("rolls back the outbox event with the business transaction", async () => {
  await expect(withTransaction(db, async (client) => {
    await client.query("INSERT INTO users (name, email) VALUES ($1, $2)", ["Owner", "owner@example.test"]);
    await insertOutboxEvent(client, eventInput("rollback"));
    expect((await client.query("SELECT id FROM outbox_events")).rowCount).toBe(1);
    throw new Error("Business operation rolled back");
  })).rejects.toThrow("Business operation rolled back");
  expect((await db.query("SELECT id FROM outbox_events")).rowCount).toBe(0);
  expect((await db.query("SELECT id FROM users")).rowCount).toBe(0);
});

test("claims due events in timestamp and ID order and commits unique leases before returning", async () => {
  const first = await insert("tie-one");
  const second = await insert("tie-two");
  const oldest = await insert("oldest");
  await db.query("UPDATE outbox_events SET next_attempt_at = $1", [new Date("2000-01-02T00:00:00Z")]);
  await db.query("UPDATE outbox_events SET next_attempt_at = $2 WHERE id = $1", [oldest.id, new Date("2000-01-01T00:00:00Z")]);

  const before = await databaseTime();
  const claimed = await claimOutboxEvents(db, { ...claimOptions, batchSize: 2 });
  const after = await databaseTime();
  const [earlierId, laterId] = [first.id, second.id].sort();
  expect(claimed.map(({ id }) => id)).toEqual([oldest.id, earlierId]);
  expect(new Set(claimed.map(({ claim_token }) => claim_token)).size).toBe(2);
  for (const event of claimed) {
    expect(event.attempts).toBe(1);
    expect(event.claim_token).toEqual(expect.any(String));
    expect(event.claim_expires_at.getTime()).toBeGreaterThanOrEqual(before + claimOptions.leaseDurationMs);
    expect(event.claim_expires_at.getTime()).toBeLessThanOrEqual(after + claimOptions.leaseDurationMs);
    expect(await readEvent(event.id)).toEqual(event);
  }
  expect((await claimOutboxEvents(db, claimOptions)).map(({ id }) => id)).toEqual([laterId]);
});

test("gives concurrent publishers disjoint batches and skips rows locked by another transaction", async () => {
  const locked = await insert("locked");
  const pending = await Promise.all(["one", "two", "three", "four"].map(insert));
  const options = { ...claimOptions, batchSize: 2 };

  await withTransaction(db, async (client) => {
    await client.query("SELECT id FROM outbox_events WHERE id = $1 FOR UPDATE", [locked.id]);
    const [first, second] = await Promise.all([claimOutboxEvents(db, options), claimOutboxEvents(db, options)]);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect([...first, ...second].map(({ id }) => id).sort()).toEqual(pending.map(({ id }) => id).sort());
  });
  expect((await claimOutboxEvents(db, claimOptions)).map(({ id }) => id)).toEqual([locked.id]);
});

test("excludes future, published, terminally failed, and actively leased events", async () => {
  const publishable = await insert("published");
  const terminal = await insert("failed");
  const active = await insert("active");
  const claims = await claimOutboxEvents(db, claimOptions);
  const publishedClaim = claims.find(({ id }) => id === publishable.id)!;
  const terminalClaim = claims.find(({ id }) => id === terminal.id)!;
  expect(await markOutboxPublished(db, publishedClaim.id, publishedClaim.claim_token)).toBe(true);
  expect(await recordOutboxFailure(db, terminalClaim.id, terminalClaim.claim_token, {
    ...failureOptions, permanentFailure: true, retryDelayMs: 0,
  })).toBe(true);
  expect(await readEvent(terminal.id)).toMatchObject({ failed_at: expect.any(Date), attempts: 1 });

  const future = await insert("future");
  await db.query("UPDATE outbox_events SET next_attempt_at = NOW() + INTERVAL '1 hour' WHERE id = $1", [future.id]);
  const due = await insert("due");
  expect((await claimOutboxEvents(db, claimOptions)).map(({ id }) => id)).toEqual([due.id]);
  expect(await readEvent(active.id)).toMatchObject({ claim_token: expect.any(String), attempts: 1 });
});

test("reclaims an expired lease and rejects expired and obsolete claim tokens", async () => {
  const event = await insert("expired");
  const [original] = await claimOutboxEvents(db, claimOptions);
  await expireClaims(event.id);

  expect(await markOutboxPublished(db, event.id, original.claim_token)).toBe(false);
  expect(await recordOutboxFailure(db, event.id, original.claim_token, failureOptions)).toBe(false);

  const [reclaimed] = await claimOutboxEvents(db, claimOptions);
  expect(reclaimed).toMatchObject({ id: event.id, attempts: 2 });
  expect(reclaimed.claim_token).not.toBe(original.claim_token);
  expect(await markOutboxPublished(db, event.id, original.claim_token)).toBe(false);
  expect(await recordOutboxFailure(db, event.id, original.claim_token, failureOptions)).toBe(false);
  expect(await readEvent(event.id)).toEqual(reclaimed);
  expect(await markOutboxPublished(db, event.id, reclaimed.claim_token)).toBe(true);
});

test("rejects publication when the lease expires while waiting for a row lock", async () => {
  const event = await insert("blocked-publication");
  const [claim] = await claimOutboxEvents(db, { ...claimOptions, leaseDurationMs: 2_000 });
  const { publisher } = await withTransaction(db, async (client) => {
    await client.query("SELECT id FROM outbox_events WHERE id = $1 FOR UPDATE", [event.id]);
    const publisher = markOutboxPublished(db, event.id, claim.claim_token);
    await expect.poll(async () => {
      const { rows: [activity] } = await db.query<{ waiting: boolean }>(
        `SELECT EXISTS (SELECT FROM pg_stat_activity
         WHERE application_name = $1 AND wait_event_type = 'Lock' AND query_start < $2) AS waiting`,
        [schema, claim.claim_expires_at],
      );
      return activity.waiting;
    }).toBe(true);
    await client.query(
      `SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM (claim_expires_at - clock_timestamp()))))
       FROM outbox_events WHERE id = $1`,
      [event.id],
    );
    return { publisher };
  });
  expect(await publisher).toBe(false);
  expect(await readEvent(event.id)).toMatchObject({ published_at: null, claim_token: claim.claim_token });
});

test("schedules retries with a bounded error and clears the error on publication", async () => {
  const event = await insert("retry");
  const [claim] = await claimOutboxEvents(db, claimOptions);
  const before = await databaseTime();
  expect(await recordOutboxFailure(db, event.id, claim.claim_token, {
    ...failureOptions, errorMessage: `  Broker\0\r\nunavailable\u001b ${"x".repeat(1200)}`,
  })).toBe(true);
  const after = await databaseTime();
  const retry = await readEvent(event.id);
  expect(retry).toMatchObject({
    last_error: `Broker unavailable ${"x".repeat(981)}`,
    failed_at: null,
    claim_token: null,
    claim_expires_at: null,
    attempts: 1,
  });
  expect(retry.next_attempt_at.getTime()).toBeGreaterThanOrEqual(before + failureOptions.retryDelayMs);
  expect(retry.next_attempt_at.getTime()).toBeLessThanOrEqual(after + failureOptions.retryDelayMs);
  expect(await claimOutboxEvents(db, claimOptions)).toEqual([]);

  await db.query("UPDATE outbox_events SET next_attempt_at = NOW() WHERE id = $1", [event.id]);
  const [nextClaim] = await claimOutboxEvents(db, claimOptions);
  expect(await markOutboxPublished(db, event.id, nextClaim.claim_token)).toBe(true);
  expect(await readEvent(event.id)).toMatchObject({
    attempts: 2, published_at: expect.any(Date), claim_token: null, claim_expires_at: null, last_error: null,
  });
  expect(await markOutboxPublished(db, event.id, nextClaim.claim_token)).toBe(false);
  expect(await recordOutboxFailure(db, event.id, nextClaim.claim_token, failureOptions)).toBe(false);
});

test("marks a failure terminal when the publication attempt reaches the retry limit", async () => {
  const options = { ...claimOptions, maxAttempts: 2 };
  const failure = { ...failureOptions, retryDelayMs: 0, maxAttempts: 2 };
  const event = await insert("attempt-limit");
  const [first] = await claimOutboxEvents(db, options);
  expect(await recordOutboxFailure(db, event.id, first.claim_token, failure)).toBe(true);
  expect(await readEvent(event.id)).toMatchObject({ attempts: 1, failed_at: null });

  const [last] = await claimOutboxEvents(db, options);
  expect(await recordOutboxFailure(db, event.id, last.claim_token, failure)).toBe(true);
  expect(await readEvent(event.id)).toMatchObject({ attempts: 2, failed_at: expect.any(Date), last_error: failure.errorMessage });
  expect(await claimOutboxEvents(db, options)).toEqual([]);
  expect(await failExhaustedEvents(db, options)).toBe(0);
});

test("recovers expired final attempts in bounded concurrent batches and preserves diagnostics", async () => {
  const options = { ...claimOptions, maxAttempts: 1 };
  const [first, second, third, active] = await Promise.all(["first", "second", "third", "active"].map(insert));
  await claimOutboxEvents(db, options);
  await db.query("UPDATE outbox_events SET last_error = $2 WHERE id = $1", [first.id, "Previous diagnostic"]);
  await expireClaims(first.id, second.id, third.id);
  expect(await claimOutboxEvents(db, options)).toEqual([]);

  const recovery = { ...options, batchSize: 1 };
  expect(await Promise.all([failExhaustedEvents(db, recovery), failExhaustedEvents(db, recovery)])).toEqual([1, 1]);
  expect(await failExhaustedEvents(db, recovery)).toBe(1);
  expect(await failExhaustedEvents(db, recovery)).toBe(0);
  for (const event of [first, second, third]) {
    expect(await readEvent(event.id)).toMatchObject({
      payload: event.payload, attempts: 1, published_at: null, failed_at: expect.any(Date),
      claim_token: null, claim_expires_at: null,
    });
  }
  expect((await readEvent(first.id)).last_error).toBe("Previous diagnostic");
  expect(await readEvent(active.id)).toMatchObject({ failed_at: null, claim_token: expect.any(String) });
});
