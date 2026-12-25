import { randomUUID } from "node:crypto";
import {
  createUser,
  findActiveIncident,
  findMonitorById,
  findMonitorCheckBySlot,
  findMonitorState,
  findNotificationById,
  findNotificationByIncidentEvent,
  type Incident,
  type Monitor,
  type OutboxEvent,
} from "@argus/database";
import {
  CHECK_SCHEDULED,
  INCIDENT_OPENED,
  INCIDENT_RESOLVED,
  checkProducerRedisReady,
  connectProducerRedis,
  createMonitoringQueue,
  createMonitoringWorker,
  createNotificationQueue,
  createNotificationWorker,
  createProducerRedisConnection,
  createQueueConnection,
  createWorkerRedisConnection,
  type CheckScheduledJob,
  type IncidentNotificationJob,
} from "@argus/queue";
import supertest from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { executeHttpCheck } from "../../../monitor-worker/src/http/http.executor.js";
import type { HttpCheckResult } from "../../../monitor-worker/src/http/http.types.js";
import { createMonitorProcessor } from "../../../monitor-worker/src/monitor.processor.js";
import type { EmailProvider } from "@argus/email";
import { createNotificationProcessor } from "../../../notification-worker/src/notification.processor.js";
import { createNotificationService } from "../../../notification-worker/src/notification.service.js";
import { routeOutboxEvent } from "../../../outbox-publisher/src/publisher.router.js";
import { runPublisherIteration } from "../../../outbox-publisher/src/publisher.service.js";
import { runSchedulerTick } from "../../../scheduler/src/scheduler.service.js";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const { db, redisUrl, schema, logger } = api;
const monitorsPath = "/api/v1/monitors";
const checksPath = "/api/v1/checks";
const dashboardPath = "/api/v1/dashboard/overview";
const notificationsPath = "/api/v1/notifications";
const recipient = "pipeline-owner@example.test";
const sender = "Argus Alerts <alerts@example.test>";
const openedProviderId = "pipeline-opened";
const resolvedProviderId = "pipeline-resolved";
const execute = vi.fn<typeof executeHttpCheck>();
const sendEmail = vi.fn<EmailProvider["sendEmail"]>();
const closeResources: Array<() => Promise<void>> = [];
const poll = { timeout: 5_000, interval: 25 };
const publisherOptions = { batchSize: 10, leaseDurationMs: 30_000, maxAttempts: 5, retryBaseMs: 100, retryMaxMs: 500 };
let monitor: Monitor;
let anchor: Date;
let ownerAuthorization: string;

async function authorization(userId: string) {
  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  return "Bearer " + await generateAccessToken(userId, 1);
}

function read(path: string, token = ownerAuthorization) {
  return supertest(api.app).get(path).set("Authorization", token);
}

beforeEach(async () => {
  const owner = await createUser(db, { name: "Pipeline Owner", email: recipient, email_verified_at: new Date() });
  ownerAuthorization = await authorization(owner.id);
  const { body } = await supertest(api.app).post(monitorsPath).set("Authorization", ownerAuthorization).send({
    name: "Pipeline API", url: "https://pipeline.example.test/", interval_seconds: 3600,
    failure_threshold: 2, recovery_threshold: 2,
  }).expect(201);
  expect(body).toMatchObject({ user_id: owner.id, state: { status: "UNKNOWN" } });
  const configured = await findMonitorById(db, owner.id, body.id);
  if (!configured) throw new Error("Expected the API to persist the monitor.");
  monitor = configured;
  const { rows: [clock] } = await db.query<{ anchor: Date }>(
    "SELECT date_trunc('second', statement_timestamp()) - INTERVAL '1 minute' AS anchor",
  );
  anchor = clock.anchor;
  execute.mockReset();
  sendEmail.mockReset();
});

afterEach(async () => {
  const failures: unknown[] = [];
  for (const close of closeResources.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Failed to close pipeline resources");
});

async function openPipeline() {
  const prefix = `${schema}:pipeline`;
  const producer = createProducerRedisConnection(redisUrl);
  producer.on("error", () => {});
  closeResources.push(async () => { if (producer.isOpen) producer.destroy(); });
  await connectProducerRedis(producer);
  const shared = createQueueConnection(producer);
  const monitoring = createMonitoringQueue(shared, prefix);
  const notification = createNotificationQueue(shared, prefix);
  for (const queue of [monitoring, notification]) {
    queue.on("error", () => {});
    closeResources.push(() => queue.close());
  }

  const monitorRedis = createWorkerRedisConnection(redisUrl, () => {});
  const monitorWorker = createMonitoringWorker(monitorRedis, createMonitorProcessor({
    db, execute, workerId: prefix, logger, shutdownSignal: new AbortController().signal,
  }), { name: prefix, prefix, concurrency: 1, lockDuration: 10_000, stalledInterval: 1_000 });
  monitorWorker.on("error", () => {});
  closeResources.push(async () => { try { await monitorWorker.close(); } finally { monitorRedis.disconnect(); } });

  const notificationRedis = createWorkerRedisConnection(redisUrl, () => {});
  const deliver = createNotificationService({
    db, delivery: { mode: "test", sender, recipient, provider: { sendEmail } },
    maxAttempts: 5, providerTimeoutMs: 100, claimDurationMs: 10_000, retryBaseMs: 100,
  });
  const notificationWorker = createNotificationWorker(notificationRedis, createNotificationProcessor(deliver, logger), {
    name: prefix, prefix, concurrency: 1, lockDuration: 10_000, stalledInterval: 1_000,
    maxStalledCount: 5, rateLimitMax: 10, rateLimitDurationMs: 1_000,
  });
  notificationWorker.on("error", () => {});
  closeResources.push(async () => { try { await notificationWorker.close(); } finally { notificationRedis.disconnect(); } });

  await Promise.all([monitorWorker.waitUntilReady(), notificationWorker.waitUntilReady()]);
  void monitorWorker.run().catch(() => {});
  void notificationWorker.run().catch(() => {});

  function publish() {
    return runPublisherIteration(db, {
      checkReady: () => checkProducerRedisReady(producer),
      publish: (event) => routeOutboxEvent(event, { monitoring, notification }),
    }, publisherOptions, logger);
  }
  return { monitoring, notification, publish };
}

type Pipeline = Awaited<ReturnType<typeof openPipeline>>;

function slot(ordinal: number) {
  return new Date(anchor.getTime() + ordinal * 1000).toISOString();
}

async function schedule(ordinal: number, configVersion = monitor.config_version) {
  const scheduledAt = slot(ordinal);
  const intervalMs = monitor.interval_seconds * 1_000;
  const missedSlots = new Date(Date.parse(scheduledAt) - 2 * intervalMs);
  await db.query("UPDATE monitors SET next_check_at = $2 WHERE id = $1", [monitor.id, missedSlots]);
  expect(await runSchedulerTick(db, 10)).toBe(1);
  expect((await findMonitorById(db, monitor.user_id, monitor.id))?.next_check_at)
    .toEqual(new Date(Date.parse(scheduledAt) + intervalMs));
  expect(await runSchedulerTick(db, 10)).toBe(0);
  const { rows: [event] } = await db.query<OutboxEvent<CheckScheduledJob>>(
    "SELECT * FROM outbox_events WHERE event_type = $1 AND deduplication_key = $2",
    [CHECK_SCHEDULED, `${monitor.id}:${scheduledAt}`],
  );
  expect(event).toMatchObject({ payload: { monitorId: monitor.id, scheduledAt, configVersion }, published_at: null });
  return event;
}

function measurement(result: "success" | "failed", ordinal: number): HttpCheckResult {
  const startedAt = new Date(slot(ordinal));
  const timing = { startedAt, completedAt: new Date(startedAt.getTime() + 50), responseTimeMs: 50 };
  if (result === "success") {
    return { ...timing, kind: "success", statusCode: 200, responseSizeBytes: 10, isSuccess: true, errorType: null, errorMessage: null };
  }
  return { ...timing, kind: "failed", statusCode: 503, responseSizeBytes: 10, isSuccess: false,
    errorType: "UNEXPECTED_STATUS", errorMessage: "Unexpected HTTP status" };
}

async function publishCheck(pipeline: Pipeline, event: OutboxEvent<CheckScheduledJob>) {
  expect(await pipeline.monitoring.getJob(event.id)).toBeUndefined();
  expect(await pipeline.publish()).toMatchObject({ claimed: 1, published: 1, infrastructureFailure: false });
  const job = await pipeline.monitoring.getJob(event.id);
  expect(job).toMatchObject({ name: CHECK_SCHEDULED, data: event.payload });
  expect((await db.query("SELECT published_at FROM outbox_events WHERE id = $1", [event.id])).rows[0])
    .toEqual({ published_at: expect.any(Date) });
  return job!;
}

async function processCheck(pipeline: Pipeline, ordinal: number, result: "success" | "failed", status = "stored") {
  const scheduled = await schedule(ordinal);
  execute.mockResolvedValueOnce(measurement(result, ordinal));
  const job = await publishCheck(pipeline, scheduled);
  await expect.poll(() => job.getState(), poll).toBe("completed");
  expect(await pipeline.monitoring.getJob(job.id!)).toMatchObject({ returnvalue: { status } });
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(ordinal))).toMatchObject({
    is_success: result === "success", outbox_event_id: scheduled.id,
  });
  return scheduled;
}

function incidentEvents() {
  return db.query<OutboxEvent<IncidentNotificationJob>>(
    "SELECT * FROM outbox_events WHERE event_type IN ($1, $2) ORDER BY created_at, id",
    [INCIDENT_OPENED, INCIDENT_RESOLVED],
  ).then(({ rows }) => rows);
}

async function publishNotification(pipeline: Pipeline, event: OutboxEvent<IncidentNotificationJob>, providerMessageId: string) {
  expect(await pipeline.notification.getJob(event.id)).toBeUndefined();
  sendEmail.mockResolvedValueOnce({ kind: "accepted", providerMessageId });
  expect(await pipeline.publish()).toMatchObject({ claimed: 1, published: 1, infrastructureFailure: false });
  const job = await pipeline.notification.getJob(event.id);
  expect(job).toMatchObject({ name: event.event_type, data: event.payload });
  await expect.poll(() => job!.getState(), poll).toBe("completed");
  const notification = await findNotificationById(db, event.payload.notificationId);
  expect(notification).toMatchObject({ status: "SENT", attempts: 1, provider_message_id: providerMessageId,
    sent_at: expect.any(Date), completed_at: expect.any(Date), claim_token: null });
  expect(sendEmail).toHaveBeenLastCalledWith(notification!.prepared_email, notification!.first_attempt_at);
  return notification;
}

test("schedules an outage and recovery end to end with one accepted email per transition", async () => {
  const pipeline = await openPipeline();
  await processCheck(pipeline, 1, "failed");
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "SUSPECT", consecutive_failures: 1 });
  expect(await findActiveIncident(db, monitor.id)).toBeNull();
  expect(await incidentEvents()).toEqual([]);

  const outageCheck = await processCheck(pipeline, 2, "failed");
  const incident = await findActiveIncident(db, monitor.id);
  expect(incident).toMatchObject({ started_at: new Date(slot(1)), resolved_at: null });
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "DOWN", consecutive_failures: 2 });
  const opened = await findNotificationByIncidentEvent(db, incident!.id, "OPENED", "EMAIL");
  expect(opened).toMatchObject({ status: "PENDING", attempts: 0, recipient });
  const outageEvents = await incidentEvents();
  expect(outageEvents).toEqual([expect.objectContaining({
    event_type: INCIDENT_OPENED, deduplication_key: opened!.id, published_at: null,
    payload: { incidentId: incident!.id, notificationId: opened!.id },
  })]);
  const [openedEvent] = outageEvents;
  const sentOpened = await publishNotification(pipeline, openedEvent, openedProviderId);
  const { body: outageDashboard } = await read(dashboardPath).expect(200);
  expect(outageDashboard.incident_summary).toEqual({ open_incidents: 1, opened_incidents: 1, recovered_incidents: 0 });
  expect(outageDashboard.recent_incidents).toMatchObject([{ id: incident!.id, status: "OPEN" }]);
  expect(outageDashboard.monitors_requiring_attention).toMatchObject([{ monitor_id: monitor.id, status: "DOWN" }]);

  await processCheck(pipeline, 3, "failed");
  const repeatedCheck = await pipeline.monitoring.add(CHECK_SCHEDULED, outageCheck.payload, { jobId: randomUUID() });
  await expect.poll(() => repeatedCheck.getState(), poll).toBe("completed");
  expect(await pipeline.monitoring.getJob(repeatedCheck.id!)).toMatchObject({ returnvalue: { status: "duplicate" } });
  const repeatedNotification = await pipeline.notification.add(INCIDENT_OPENED, openedEvent.payload, { jobId: randomUUID() });
  await expect.poll(() => repeatedNotification.getState(), poll).toBe("completed");
  expect(await pipeline.notification.getJob(repeatedNotification.id!)).toMatchObject({ returnvalue: { status: "terminal" } });
  expect(await findNotificationById(db, opened!.id)).toEqual(sentOpened);
  expect(await incidentEvents()).toHaveLength(1);
  expect(sendEmail).toHaveBeenCalledTimes(1);

  await processCheck(pipeline, 4, "success");
  expect(await findActiveIncident(db, monitor.id)).toEqual(incident);
  expect(await incidentEvents()).toHaveLength(1);
  await processCheck(pipeline, 5, "success");
  expect(await findActiveIncident(db, monitor.id)).toBeNull();
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "UP", consecutive_successes: 2 });
  expect((await db.query<Incident>("SELECT * FROM incidents WHERE monitor_id = $1", [monitor.id])).rows).toEqual([
    expect.objectContaining({ id: incident!.id, resolution_reason: "RECOVERED", resolved_at: expect.any(Date) }),
  ]);
  const resolved = await findNotificationByIncidentEvent(db, incident!.id, "RESOLVED", "EMAIL");
  expect(resolved).toMatchObject({ status: "PENDING", attempts: 0, recipient });
  expect(resolved!.id).not.toBe(opened!.id);
  const events = await incidentEvents();
  expect(events).toHaveLength(2);
  const resolvedEvent = events.find(({ event_type }) => event_type === INCIDENT_RESOLVED)!;
  expect(resolvedEvent).toMatchObject({ deduplication_key: resolved!.id, published_at: null,
    payload: { incidentId: incident!.id, notificationId: resolved!.id } });
  const sentResolved = await publishNotification(pipeline, resolvedEvent, resolvedProviderId);

  expect(sendEmail).toHaveBeenCalledTimes(2);
  expect(execute).toHaveBeenCalledTimes(5);
  expect(sentOpened?.prepared_email?.idempotencyKey).not.toBe(sentResolved?.prepared_email?.idempotencyKey);
  expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(2);

  const monitorPath = monitorsPath + "/" + monitor.id;
  const notifications = [resolved!.id, opened!.id];
  const { body: detail } = await read(monitorPath).expect(200);
  expect(detail.state).toMatchObject({ status: "UP", consecutive_successes: 2, last_status_code: 200 });
  const { body: history } = await read(checksPath).expect(200);
  expect(history.next_cursor).toBeNull();
  expect(history.items).toMatchObject([5, 4, 3, 2, 1].map((ordinal) => ({
    monitor_id: monitor.id,
    scheduled_at: slot(ordinal).replace("Z", "000Z"),
    is_success: ordinal >= 4,
    status_code: ordinal >= 4 ? 200 : 503,
  })));
  await read(monitorPath + "/checks").expect(200, history);

  const summary = {
    total_checks: 5, successful_checks: 2, failed_checks: 3, uptime_percentage: 40,
    avg_response_time_ms: 50, p95_response_time_ms: 50, latency_sample_count: 2,
  };
  const { body: analytics } = await read(monitorPath + "/analytics").expect(200);
  expect(analytics.summary).toMatchObject(summary);
  expect(analytics.status_code_distribution).toEqual([{ status_code: 200, count: 2 }, { status_code: 503, count: 3 }]);
  const { body: recoveredDashboard } = await read(dashboardPath).expect(200);
  expect(recoveredDashboard.check_summary).toEqual(summary);
  expect(recoveredDashboard.incident_summary).toEqual({ open_incidents: 0, opened_incidents: 1, recovered_incidents: 1 });
  expect(recoveredDashboard.recent_incidents)
    .toMatchObject([{ id: incident!.id, status: "CLOSED", resolution_reason: "RECOVERED" }]);
  expect(recoveredDashboard.monitors_requiring_attention).toEqual([]);

  const { body: notices } = await read(notificationsPath).expect(200);
  expect(notices.items).toMatchObject(notifications.map((id, index) => ({
    id, monitor_id: monitor.id, incident_id: incident!.id, status: "SENT", attempts: 1,
    event_type: index === 0 ? "RESOLVED" : "OPENED",
  })));
  for (const item of notices.items) {
    const { body } = await read(notificationsPath + "/" + item.id).expect(200);
    expect(body).toMatchObject(item);
  }
});

test("protects the monitoring pipeline's results from unauthenticated requests and another account", async () => {
  const pipeline = await openPipeline();
  await processCheck(pipeline, 1, "failed");
  await processCheck(pipeline, 2, "failed");
  const [opened] = await incidentEvents();
  await publishNotification(pipeline, opened, openedProviderId);
  const other = await createUser(db, { name: "Other Owner", email: "other-pipeline-owner@example.test" });
  const otherAuthorization = await authorization(other.id);
  const monitorPath = monitorsPath + "/" + monitor.id;
  const memberPaths = [
    monitorPath, monitorPath + "/checks", monitorPath + "/analytics",
    notificationsPath + "/" + opened.payload.notificationId,
  ];

  for (const path of [monitorsPath, checksPath, notificationsPath, dashboardPath, ...memberPaths]) {
    await supertest(api.app).get(path).expect(401);
  }
  for (const path of memberPaths) {
    await read(path, otherAuthorization).expect(404);
  }
  await read(monitorsPath, otherAuthorization).expect(200, { items: [], limit: 20, offset: 0 });
  const emptyHistory = { items: [], next_cursor: null };
  await read(checksPath, otherAuthorization).expect(200, emptyHistory);
  await read(checksPath, otherAuthorization).query({ monitor_id: monitor.id }).expect(404);
  await read(notificationsPath, otherAuthorization).expect(200, emptyHistory);
  await read(notificationsPath, otherAuthorization).query({ incident_id: opened.payload.incidentId }).expect(200, emptyHistory);
  const { body } = await read(dashboardPath, otherAuthorization).expect(200);
  expect(body).toMatchObject({
    monitor_summary: { total_monitors: 0 },
    check_summary: { total_checks: 0, uptime_percentage: null },
    incident_summary: { open_incidents: 0, opened_incidents: 0, recovered_incidents: 0 },
    recent_incidents: [],
    monitors_requiring_attention: [],
  });
});

test("historical checks and obsolete jobs cannot generate alerts after an administrative closure", async () => {
  const pipeline = await openPipeline();
  await processCheck(pipeline, 2, "failed");
  await processCheck(pipeline, 4, "failed");
  const [opened] = await incidentEvents();
  await publishNotification(pipeline, opened, openedProviderId);
  const down = await findMonitorState(db, monitor.id);

  await processCheck(pipeline, 3, "success", "historical");
  expect(await findMonitorState(db, monitor.id)).toEqual(down);
  expect(await findActiveIncident(db, monitor.id)).toMatchObject({ id: opened.payload.incidentId });

  const scheduledBeforeChange = await schedule(5);
  await supertest(api.app).patch(monitorsPath + "/" + monitor.id).set("Authorization", ownerAuthorization)
    .send({ timeout_ms: 6_000 }).expect(200);
  expect((await findMonitorById(db, monitor.user_id, monitor.id))?.config_version).toBe(monitor.config_version + 1);
  const job = await publishCheck(pipeline, scheduledBeforeChange);
  await expect.poll(() => job.getState(), poll).toBe("completed");
  expect(await pipeline.monitoring.getJob(job.id!)).toMatchObject({ returnvalue: { status: "obsolete" } });
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(5))).toBeNull();
  expect(await findActiveIncident(db, monitor.id)).toBeNull();
  expect((await db.query("SELECT resolution_reason FROM incidents WHERE id = $1", [opened.payload.incidentId])).rows)
    .toEqual([{ resolution_reason: "CONFIGURATION_CHANGED" }]);
  expect(await findNotificationByIncidentEvent(db, opened.payload.incidentId, "RESOLVED", "EMAIL")).toBeNull();
  expect((await incidentEvents()).map(({ event_type }) => event_type)).toEqual([INCIDENT_OPENED]);
  expect(execute).toHaveBeenCalledTimes(3);
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

test.each([
  ["notifications", "false"],
  ["outbox_events", "event_type <> 'INCIDENT_OPENED'"],
] as const)("a failure writing %s rolls back the outage and defers the BullMQ job", async (table, condition) => {
  const pipeline = await openPipeline();
  await processCheck(pipeline, 1, "failed");
  const before = await findMonitorState(db, monitor.id);
  const scheduled = await schedule(2);
  execute.mockResolvedValue(measurement("failed", 2));
  await db.query(`ALTER TABLE ${table} ADD CONSTRAINT reject_pipeline_write CHECK (${condition}) NOT VALID`);
  try {
    const job = await publishCheck(pipeline, scheduled);
    await expect.poll(() => job.getState(), poll).toBe("delayed");
    await job.changeDelay(30_000);
    expect(await pipeline.monitoring.getJob(job.id!)).toMatchObject({ attemptsMade: 1, returnvalue: null });
    expect(await findMonitorState(db, monitor.id)).toEqual(before);
    expect(await findMonitorCheckBySlot(db, monitor.id, slot(2))).toBeNull();
    expect(await findActiveIncident(db, monitor.id)).toBeNull();
    expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(0);
    expect(await incidentEvents()).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  } finally {
    await db.query(`ALTER TABLE ${table} DROP CONSTRAINT reject_pipeline_write`);
  }

  const job = (await pipeline.monitoring.getJob(scheduled.id))!;
  await job.promote();
  await expect.poll(() => job.getState(), poll).toBe("completed");
  const committedCheck = await findMonitorCheckBySlot(db, monitor.id, slot(2));
  const committedState = await findMonitorState(db, monitor.id);
  const incident = await findActiveIncident(db, monitor.id);
  expect(committedCheck).toMatchObject({ outbox_event_id: scheduled.id });
  expect(committedState).toMatchObject({ status: "DOWN", consecutive_failures: 2 });
  const [event] = await incidentEvents();
  expect(event).toMatchObject({ event_type: INCIDENT_OPENED, payload: { incidentId: incident!.id } });
  expect((await db.query("SELECT id FROM notifications")).rows).toEqual([{ id: event.payload.notificationId }]);

  const replay = await pipeline.monitoring.add(CHECK_SCHEDULED, scheduled.payload, { jobId: randomUUID() });
  await expect.poll(() => replay.getState(), poll).toBe("completed");
  expect(await pipeline.monitoring.getJob(replay.id!)).toMatchObject({ returnvalue: { status: "duplicate" } });
  expect(await findMonitorCheckBySlot(db, monitor.id, slot(2))).toEqual(committedCheck);
  expect(await findMonitorState(db, monitor.id)).toEqual(committedState);
  expect(await findActiveIncident(db, monitor.id)).toEqual(incident);
  expect(await incidentEvents()).toEqual([event]);
});
