import { randomUUID } from "node:crypto";
import { claimOutboxEvents, createDatabasePool, insertOutboxEvent, withTransaction, type OutboxEvent, type OutboxPayload } from "@argus/database";
import {
  CHECK_SCHEDULED,
  INCIDENT_OPENED,
  INCIDENT_RESOLVED,
  checkProducerRedisReady,
  connectProducerRedis,
  createMonitoringQueue,
  createNotificationQueue,
  createProducerRedisConnection,
  createQueueConnection,
} from "@argus/queue";
import { afterEach, expect, test } from "vitest";
import { routeOutboxEvent } from "../../../outbox-publisher/src/publisher.router.js";
import { runPublisherIteration, type PublisherTransport } from "../../../outbox-publisher/src/publisher.service.js";
import { createIntegrationContext } from "./setup.js";

const { db, databaseUrl, redisUrl, schema, logger } = createIntegrationContext();
const prefix = schema + ":queues";
const options = { batchSize: 10, leaseDurationMs: 30_000, maxAttempts: 10, retryBaseMs: 5_000, retryMaxMs: 300_000 };
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
});

async function openPublisher() {
  const connection = createProducerRedisConnection(redisUrl);
  connection.on("error", () => {});
  cleanups.push(async () => { if (connection.isOpen) connection.destroy(); });
  await connectProducerRedis(connection);
  const shared = createQueueConnection(connection);
  const queues = { monitoring: createMonitoringQueue(shared, prefix), notification: createNotificationQueue(shared, prefix) };
  const closeConnection = cleanups.pop()!;
  cleanups.push(async () => {
    try {
      await Promise.all(Object.values(queues).map((queue) => queue.close()));
    } finally {
      await closeConnection();
    }
  });
  for (const queue of Object.values(queues)) queue.on("error", () => {});
  await Promise.all(Object.values(queues).map((queue) => queue.waitUntilReady()));
  const transport: PublisherTransport = {
    checkReady: () => checkProducerRedisReady(connection),
    publish: (event) => routeOutboxEvent(event, queues),
  };
  return { connection, queues, transport };
}

function scheduledPayload() {
  return { monitorId: randomUUID(), scheduledAt: "2026-12-23T12:34:56.123456Z", configVersion: 3 };
}

function insert(eventType: string = CHECK_SCHEDULED, payload: OutboxPayload = scheduledPayload()) {
  return withTransaction(db, (client) => insertOutboxEvent(client, {
    event_type: eventType, deduplication_key: randomUUID(), payload,
  }));
}

async function readEvent(id: string) {
  const { rows: [event] } = await db.query<OutboxEvent>("SELECT * FROM outbox_events WHERE id = $1", [id]);
  return event;
}

async function makeDue(id: string) {
  await db.query("UPDATE outbox_events SET next_attempt_at = statement_timestamp() WHERE id = $1", [id]);
}

async function expireClaim(id: string) {
  await db.query("UPDATE outbox_events SET claim_expires_at = statement_timestamp() - INTERVAL '1 second' WHERE id = $1", [id]);
}

async function databaseTime() {
  const { rows: [row] } = await db.query<{ timestamp: Date }>("SELECT clock_timestamp() AS timestamp");
  return row.timestamp.getTime();
}

test("routes scheduled and incident events to their queues using the event UUIDs and minimal payloads", async () => {
  const { queues, transport } = await openPublisher();
  const checkPayload = scheduledPayload();
  const openedPayload = { incidentId: randomUUID(), notificationId: randomUUID() };
  const resolvedPayload = { incidentId: randomUUID(), notificationId: randomUUID() };
  const events = await Promise.all([
    insert(CHECK_SCHEDULED, { ...checkPayload, url: "https://private.example.test", credentials: "ignored" }),
    insert(INCIDENT_OPENED, { ...openedPayload, claim_token: "ignored" }),
    insert(INCIDENT_RESOLVED, resolvedPayload),
  ]);

  const result = await runPublisherIteration(db, {
    ...transport,
    publish: async (event) => {
      expect(await readEvent(event.id)).toMatchObject({ claim_token: expect.any(String), published_at: null });
      return transport.publish(event);
    },
  }, options, logger);
  expect(result).toEqual({ claimed: 3, published: 3, recovered: 0, infrastructureFailure: false });
  const [check, opened, resolved] = events;
  expect(await queues.monitoring.getJob(check.id)).toMatchObject({
    id: check.id, name: CHECK_SCHEDULED, data: checkPayload,
    opts: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: { age: 86400, count: 50_000 },
      removeOnFail: { age: 604800, count: 50_000 },
    },
  });
  expect(await queues.notification.getJob(opened.id)).toMatchObject({
    id: opened.id, name: INCIDENT_OPENED, data: openedPayload,
    opts: { attempts: 5, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: { age: 2_592_000 }, removeOnFail: false },
  });
  expect(await queues.notification.getJob(resolved.id)).toMatchObject({ id: resolved.id, name: INCIDENT_RESOLVED, data: resolvedPayload });
  expect((await queues.monitoring.getJob(check.id))?.data).toEqual(checkPayload);
  expect((await queues.notification.getJob(opened.id))?.data).toEqual(openedPayload);
  expect((await queues.notification.getJob(resolved.id))?.data).toEqual(resolvedPayload);
  expect(await queues.monitoring.getWaitingCount()).toBe(1);
  expect(await queues.notification.getWaitingCount()).toBe(2);
  for (const { id } of events) {
    expect(await readEvent(id)).toMatchObject({ published_at: expect.any(Date), failed_at: null, claim_token: null, attempts: 1 });
  }
});

test("drains claimed publication on shutdown without claiming another batch", async () => {
  const { queues, transport } = await openPublisher();
  const events = [await insert(), await insert()];
  const shutdown = new AbortController();

  const result = await runPublisherIteration(db, {
    ...transport,
    publish: (event) => {
      shutdown.abort();
      return transport.publish(event);
    },
  }, { ...options, batchSize: 1 }, logger, shutdown.signal);
  expect(result).toMatchObject({ claimed: 1, published: 1, infrastructureFailure: false });
  expect(await runPublisherIteration(db, transport, options, logger, shutdown.signal)).toMatchObject({
    claimed: 0, published: 0,
  });
  const stored = await Promise.all(events.map(({ id }) => readEvent(id)));
  expect(stored.filter(({ published_at }) => published_at !== null)).toHaveLength(1);
  expect(stored.filter(({ attempts }) => attempts === 0)).toHaveLength(1);
  expect(await queues.monitoring.getWaitingCount()).toBe(1);
});

test("does not claim pending events while the producer knows Redis is unavailable", async () => {
  const { connection, transport } = await openPublisher();
  const event = await insert();
  connection.destroy();

  await expect(runPublisherIteration(db, transport, options, logger)).rejects.toThrow("Redis producer is unavailable");
  expect(await readEvent(event.id)).toEqual(event);
});

test("releases the claim and schedules a retry when Redis disconnects before enqueue", async () => {
  const { connection, transport } = await openPublisher();
  const event = await insert();
  const before = await databaseTime();
  expect(await runPublisherIteration(db, {
    ...transport,
    publish: (claimed) => {
      connection.destroy();
      return transport.publish(claimed);
    },
  }, options, logger)).toMatchObject({ claimed: 1, published: 0, infrastructureFailure: true });
  const after = await databaseTime();
  const failed = await readEvent(event.id);
  expect(failed).toMatchObject({ attempts: 1, published_at: null, failed_at: null, claim_token: null });
  expect(failed.last_error).toMatch(/Redis enqueue failed/);
  expect(failed.next_attempt_at.getTime()).toBeGreaterThanOrEqual(before + options.retryBaseMs);
  expect(failed.next_attempt_at.getTime()).toBeLessThanOrEqual(after + options.retryBaseMs);

  const healthy = await openPublisher();
  expect(await healthy.queues.monitoring.getJob(event.id)).toBeUndefined();
  expect(await runPublisherIteration(db, healthy.transport, options, logger)).toMatchObject({ claimed: 0, published: 0 });
  await makeDue(event.id);
  expect(await runPublisherIteration(db, healthy.transport, options, logger)).toMatchObject({ claimed: 1, published: 1 });
  expect(await readEvent(event.id)).toMatchObject({ attempts: 2, published_at: expect.any(Date), last_error: null });
  expect(await healthy.queues.monitoring.getJob(event.id)).toMatchObject({ id: event.id });
});

test("marks malformed payloads and unsupported events permanently failed without queuing them", async () => {
  const { queues, transport } = await openPublisher();
  const malformed = await insert(CHECK_SCHEDULED, { ...scheduledPayload(), scheduledAt: "sensitive invalid input" });
  const missingNotification = await insert(INCIDENT_OPENED, { incidentId: randomUUID() });
  const unsupported = await insert("UNSUPPORTED", { secret: "sensitive invalid input" });
  expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({
    claimed: 3, published: 0, infrastructureFailure: false,
  });
  expect(await readEvent(malformed.id)).toMatchObject({
    attempts: 1, published_at: null, failed_at: expect.any(Date), last_error: "Invalid outbox event payload",
  });
  expect(await readEvent(missingNotification.id)).toMatchObject({
    attempts: 1, published_at: null, failed_at: expect.any(Date), last_error: "Invalid outbox event payload",
  });
  expect(await readEvent(unsupported.id)).toMatchObject({
    attempts: 1, published_at: null, failed_at: expect.any(Date), last_error: "Unsupported outbox event type",
  });
  expect(await queues.monitoring.getWaitingCount()).toBe(0);
  expect(await queues.notification.getWaitingCount()).toBe(0);
  expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({ claimed: 0 });
});

test("enforces maximum publication attempts and recovers an expired final attempt", async () => {
  const event = await insert();
  const limits = { ...options, maxAttempts: 2 };
  for (let attempt = 1; attempt <= limits.maxAttempts; attempt++) {
    const { connection, transport } = await openPublisher();
    await makeDue(event.id);
    await runPublisherIteration(db, {
      ...transport,
      publish: (claimed) => {
        connection.destroy();
        return transport.publish(claimed);
      },
    }, limits, logger);
    const stored = await readEvent(event.id);
    expect(stored).toMatchObject({ published_at: null, attempts: attempt, claim_token: null });
    expect(stored.failed_at).toEqual(attempt === limits.maxAttempts ? expect.any(Date) : null);
  }

  const abandoned = await insert();
  const finalAttempt = { ...limits, maxAttempts: 1 };
  expect((await claimOutboxEvents(db, finalAttempt)).map(({ id }) => id)).toEqual([abandoned.id]);
  const healthy = await openPublisher();
  expect(await runPublisherIteration(db, healthy.transport, finalAttempt, logger)).toMatchObject({ claimed: 0, recovered: 0 });
  await expireClaim(abandoned.id);
  expect(await runPublisherIteration(db, healthy.transport, finalAttempt, logger)).toMatchObject({ claimed: 0, recovered: 1 });
  expect(await readEvent(abandoned.id)).toMatchObject({ failed_at: expect.any(Date), published_at: null, claim_token: null });
  expect(await healthy.queues.monitoring.getWaitingCount()).toBe(0);
});

test("concurrent publishers share due work in disjoint bounded batches", async () => {
  const first = await openPublisher();
  const second = await openPublisher();
  const otherDb = createDatabasePool(databaseUrl, { options: "-c search_path=" + schema });
  cleanups.push(() => otherDb.end());
  const events = await Promise.all(Array.from({ length: 6 }, () => insert()));
  const batch = { ...options, batchSize: 3 };

  const results = await Promise.all([
    runPublisherIteration(db, first.transport, batch, logger),
    runPublisherIteration(otherDb, second.transport, batch, logger),
  ]);
  for (const result of results) expect(result).toMatchObject({ claimed: 3, published: 3 });
  expect((await first.queues.monitoring.getWaiting()).map(({ id }) => id).sort()).toEqual(events.map(({ id }) => id).sort());
  for (const { id } of events) expect(await readEvent(id)).toMatchObject({ attempts: 1, published_at: expect.any(Date) });
});

test("recovers a crash after enqueue by reusing a retained BullMQ job", async () => {
  const { queues, transport } = await openPublisher();
  const event = await insert();
  const [claim] = await claimOutboxEvents(db, options);
  expect(await transport.publish(claim)).toBe("enqueued");
  expect(await readEvent(event.id)).toMatchObject({ published_at: null, claim_token: claim.claim_token });
  const original = await queues.monitoring.getJob(event.id);
  expect(original).toBeDefined();
  await expireClaim(event.id);

  expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({ claimed: 1, published: 1 });
  expect(await queues.monitoring.getWaitingCount()).toBe(1);
  expect(await queues.monitoring.getJob(event.id)).toMatchObject({ id: event.id, timestamp: original!.timestamp });
  expect(await readEvent(event.id)).toMatchObject({ attempts: 2, published_at: expect.any(Date), claim_token: null });
});

test("keeps a claim recoverable when the database cannot confirm a successful enqueue", async () => {
  const { queues, transport } = await openPublisher();
  const event = await insert();
  await db.query("ALTER TABLE outbox_events ADD CONSTRAINT reject_publication CHECK (published_at IS NULL) NOT VALID");
  try {
    expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({
      claimed: 1, published: 0, infrastructureFailure: true,
    });
    expect(await queues.monitoring.getJob(event.id)).toMatchObject({ id: event.id });
    expect(await readEvent(event.id)).toMatchObject({
      published_at: null, claim_token: expect.any(String), claim_expires_at: expect.any(Date), last_error: null,
    });
    expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({ claimed: 0 });
  } finally {
    await db.query("ALTER TABLE outbox_events DROP CONSTRAINT reject_publication");
  }
  await expireClaim(event.id);
  expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({ claimed: 1, published: 1 });
  expect(await queues.monitoring.getWaitingCount()).toBe(1);
});

test("retries a lost enqueue response with the same job ID", async () => {
  const { queues, transport } = await openPublisher();
  const event = await insert();
  expect(await runPublisherIteration(db, {
    ...transport,
    publish: async (claimed) => {
      await transport.publish(claimed);
      throw new Error("Simulated Redis command timeout after insertion");
    },
  }, options, logger)).toMatchObject({ claimed: 1, published: 0, infrastructureFailure: true });
  expect(await readEvent(event.id)).toMatchObject({ published_at: null, failed_at: null, claim_token: null });

  await makeDue(event.id);
  expect(await runPublisherIteration(db, transport, options, logger)).toMatchObject({ claimed: 1, published: 1 });
  expect((await queues.monitoring.getWaiting()).map(({ id }) => id)).toEqual([event.id]);
});

test.each([false, true])("an obsolete publisher cannot change a newer claim after enqueue error %s", async (enqueueError) => {
  const { transport } = await openPublisher();
  const event = await insert();
  let onEnqueued!: () => void;
  let resume!: () => void;
  const enqueued = new Promise<void>((resolve) => { onEnqueued = resolve; });
  const resumePublication = new Promise<void>((resolve) => { resume = resolve; });
  const original = runPublisherIteration(db, {
    ...transport,
    publish: async (claimed) => {
      const result = await transport.publish(claimed);
      onEnqueued();
      await resumePublication;
      if (enqueueError) throw new Error("Simulated interrupted enqueue response");
      return result;
    },
  }, options, logger);
  try {
    await Promise.race([enqueued, original.then(() => { throw new Error("Publisher finished before enqueue"); })]);
    const previous = await readEvent(event.id);
    await expireClaim(event.id);
    const [current] = await claimOutboxEvents(db, options);
    expect(current.claim_token).not.toBe(previous.claim_token);
    resume();
    expect(await original).toMatchObject({ claimed: 1, published: 0 });
    expect(await readEvent(event.id)).toEqual(current);
  } finally {
    resume();
    await original;
  }
});
