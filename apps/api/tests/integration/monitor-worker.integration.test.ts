import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  createIncident,
  createMonitorWithState,
  createUser,
  findMonitorCheckBySlot,
  findMonitorState,
  softDeleteMonitor,
  withTransaction,
  type Incident,
  type Monitor,
} from "@argus/database";
import {
  CHECK_SCHEDULED,
  connectProducerRedis,
  createMonitoringQueue,
  createMonitoringWorker,
  createProducerRedisConnection,
  createQueueConnection,
  createWorkerRedisConnection,
  type CheckScheduledJob,
  type MonitoringWorkerOptions,
} from "@argus/queue";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { executeHttpCheck } from "../../../monitor-worker/src/http/http.executor.js";
import type { HttpCheckResult } from "../../../monitor-worker/src/http/http.types.js";
import { createMonitorProcessor } from "../../../monitor-worker/src/monitor.processor.js";
import { drainMonitoringWorker } from "../../../monitor-worker/src/worker.lifecycle.js";
import { deleteMonitor, pauseMonitor, resumeMonitor, updateMonitor } from "../../src/modules/monitor/monitor.service.js";
import { createIntegrationContext } from "./setup.js";

const { db, schema, redisUrl, logger } = createIntegrationContext();
const prefix = `${schema}:monitor-worker`;
const scheduledAt = "2026-12-23T12:34:56.123456Z";
const waitOptions = { timeout: 8_000, interval: 25 };
const timing = { startedAt: new Date("2026-12-23T12:34:57.000Z"), completedAt: new Date("2026-12-23T12:34:57.100Z"), responseTimeMs: 100 };
const success: HttpCheckResult = {
  ...timing, kind: "success", statusCode: 200, responseSizeBytes: 50, isSuccess: true, errorType: null, errorMessage: null,
};

type Processor = ReturnType<typeof createMonitorProcessor>;
type Job = Awaited<ReturnType<ReturnType<typeof createMonitoringQueue>["add"]>>;
const cleanups: Array<() => Promise<void>> = [];
let queue: ReturnType<typeof createMonitoringQueue>;
let monitor: Monitor;

beforeEach(async () => {
  const owner = await createUser(db, { name: "Owner", email: "monitor-worker@example.test" });
  monitor = await createMonitorWithState(db, owner.id, {
    name: "Homepage", url: "https://example.com/health", method: "HEAD", timeout_ms: 2500,
  });
  const client = createProducerRedisConnection(redisUrl);
  client.on("error", () => {});
  try {
    await connectProducerRedis(client);
    queue = createMonitoringQueue(createQueueConnection(client), prefix);
    queue.on("error", () => {});
    cleanups.push(async () => {
      try { await queue.close(); } finally { if (client.isOpen) client.destroy(); }
    });
    await queue.waitUntilReady();
  } catch (error) {
    if (client.isOpen) client.destroy();
    throw error;
  }
});

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function payload(overrides: Partial<CheckScheduledJob> = {}): CheckScheduledJob {
  return { monitorId: monitor.id, configVersion: monitor.config_version, scheduledAt, ...overrides };
}

function addCheck(jobData = payload(), options: Parameters<typeof queue.add>[2] = {}) {
  return queue.add(CHECK_SCHEDULED, jobData, { jobId: randomUUID(), ...options });
}

async function openWorker(
  execute: typeof executeHttpCheck,
  options: Partial<MonitoringWorkerOptions> = {},
  wrap: (processor: Processor) => Processor = (processor) => processor,
) {
  const workerId = `test-worker:${randomUUID()}`;
  const interrupted = new AbortController();
  const connection = createWorkerRedisConnection(redisUrl, () => {});
  const processor = createMonitorProcessor({ db, logger, workerId, shutdownSignal: interrupted.signal, execute });
  const worker = createMonitoringWorker(connection, wrap(processor), {
    name: workerId, concurrency: 2, lockDuration: 30_000, stalledInterval: 30_000, prefix, ...options,
  });
  worker.on("error", () => {});
  cleanups.push(async () => {
    try { await worker.close(true); } finally { interrupted.abort(); connection.disconnect(); }
  });
  await worker.waitUntilReady();
  const running = worker.run();
  void running.catch(() => {});
  return { worker, running, interrupted, workerId };
}

async function waitForState(job: Job, expected = "completed") {
  await expect.poll(() => job.getState(), waitOptions).toBe(expected);
  return (await queue.getJob(job.id!))!;
}

test("consumes a job, uses PostgreSQL configuration, and persists the check before acknowledging it", async () => {
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  const { workerId } = await openWorker(execute);
  const data = { ...payload(), url: "http://localhost/private", method: "POST", expectedStatus: 999 };
  const job = await addCheck(data);
  const completed = await waitForState(job);
  expect(completed.returnvalue).toEqual({ status: "stored" });
  expect(execute).toHaveBeenCalledExactlyOnceWith({
    url: monitor.url, method: monitor.method, expectedStatus: monitor.expected_status,
    timeoutMs: monitor.timeout_ms, signal: expect.any(AbortSignal),
  });
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({
    outbox_event_id: job.id, config_version: monitor.config_version, worker_id: workerId, scheduled_at: scheduledAt,
    status_code: 200, is_success: true, response_size_bytes: "50", response_time_ms: 100, error_type: null,
  });
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "UP", consecutive_successes: 1 });
});

test.each(["TIMEOUT", "UNEXPECTED_STATUS"] as const)("stores target failures of type %s without processing retries", async (errorType) => {
  const statusCode = errorType === "TIMEOUT" ? null : 503;
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue({
    ...timing, kind: "failed", statusCode, responseSizeBytes: null, isSuccess: false, errorType, errorMessage: "Safe diagnostic",
  });
  await openWorker(execute);
  const job = await addCheck();
  const completed = await waitForState(job);
  expect(completed.attemptsStarted).toBe(1);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({
    is_success: false, status_code: statusCode, error_type: errorType,
  });
});

test("retries after an actual PostgreSQL persistence failure", async () => {
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  const { worker } = await openWorker(execute);
  await db.query("ALTER TABLE monitor_checks ADD CONSTRAINT reject_measurement CHECK (false) NOT VALID");
  const failed = once(worker, "failed");
  let job: Job;
  try {
    job = await addCheck(payload(), { backoff: { type: "exponential", delay: 1000 } });
    const [failedJob, error] = await failed;
    expect(failedJob.id).toBe(job.id);
    expect(error.message).toBe("Monitor check database persistence failed");
    expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toBeNull();
  } finally {
    await db.query("ALTER TABLE monitor_checks DROP CONSTRAINT reject_measurement");
  }
  const completed = await waitForState(job);
  expect(completed.attemptsStarted).toBe(2);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({ outbox_event_id: job.id });
});

test("treats a duplicate scheduled slot as a successful no-op before HTTP", async () => {
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  await openWorker(execute);
  const first = await addCheck();
  await waitForState(first);
  const second = await addCheck();
  expect((await waitForState(second)).returnvalue).toEqual({ status: "duplicate" });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({ outbox_event_id: first.id });
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ consecutive_successes: 1 });
  expect((await db.query("SELECT id FROM monitor_checks")).rowCount).toBe(1);
});

test("two workers racing the same failed slot persist one check, incident, and notification intent", async () => {
  await db.query("UPDATE monitors SET failure_threshold = 1 WHERE id = $1", [monitor.id]);
  const finish = deferred();
  const failure: HttpCheckResult = {
    ...timing, kind: "failed", statusCode: 503, responseSizeBytes: 10, isSuccess: false,
    errorType: "UNEXPECTED_STATUS", errorMessage: "Unexpected HTTP status",
  };
  const execute = vi.fn<typeof executeHttpCheck>().mockImplementation(async () => {
    await finish.promise;
    return failure;
  });
  const { workerId: first } = await openWorker(execute, { concurrency: 1 });
  const { workerId: second } = await openWorker(execute, { concurrency: 1 });
  const jobs = await Promise.all([addCheck(), addCheck()]);
  try {
    await expect.poll(() => execute.mock.calls.length, waitOptions).toBe(2);
  } finally {
    finish.resolve();
  }
  const results = await Promise.all(jobs.map((job) => waitForState(job)));
  expect(results.map((job) => job.returnvalue)).toEqual(expect.arrayContaining([{ status: "duplicate" }, { status: "stored" }]));
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "DOWN", consecutive_failures: 1 });
  const check = await findMonitorCheckBySlot(db, monitor.id, scheduledAt);
  expect([first, second]).toContain(check?.worker_id);
  expect((await db.query("SELECT id FROM monitor_checks")).rows).toEqual([{ id: check?.id }]);
  const { rows: incidents } = await db.query("SELECT id FROM incidents WHERE monitor_id = $1", [monitor.id]);
  expect(incidents).toHaveLength(1);
  const { rows: notices } = await db.query("SELECT id, incident_id, event_type FROM notifications");
  expect(notices).toEqual([{ id: expect.any(String), incident_id: incidents[0].id, event_type: "OPENED" }]);
  expect((await db.query("SELECT event_type, deduplication_key FROM outbox_events")).rows)
    .toEqual([{ event_type: "INCIDENT_OPENED", deduplication_key: notices[0].id }]);
});

test("skips missing, paused, deleted, and obsolete monitor jobs before executing HTTP", async () => {
  const paused = await createMonitorWithState(db, monitor.user_id, { name: "Paused", url: monitor.url, is_active: false });
  const deleted = await createMonitorWithState(db, monitor.user_id, { name: "Deleted", url: monitor.url });
  await softDeleteMonitor(db, deleted.user_id, deleted.id);
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  await openWorker(execute);
  const jobs = await Promise.all([
    addCheck(payload({ monitorId: randomUUID() })), addCheck(payload({ monitorId: paused.id })),
    addCheck(payload({ monitorId: deleted.id })), addCheck(payload({ configVersion: monitor.config_version + 1 })),
  ]);
  const results = await Promise.all(jobs.map((job) => waitForState(job)));
  expect(results.map((job) => job.returnvalue)).toEqual([
    { status: "missing" }, { status: "inactive" }, { status: "inactive" }, { status: "obsolete" },
  ]);
  expect(execute).not.toHaveBeenCalled();
  expect((await db.query("SELECT id FROM monitor_checks")).rowCount).toBe(0);
});

test.each(["updated", "paused", "resumed", "soft-deleted", "removed"] as const)("rechecks a monitor %s during execution", async (change) => {
  const failureAt = new Date("2000-01-01T00:00:00Z");
  await withTransaction(db, async (client) => {
    await client.query(
      `UPDATE monitor_states SET status = 'DOWN', consecutive_failures = 3, failure_streak_started_at = $2,
         last_processed_at = $2, last_checked_at = $2 WHERE monitor_id = $1`,
      [monitor.id, failureAt],
    );
    await createIncident(client, {
      monitor_id: monitor.id, config_version: monitor.config_version, started_at: failureAt, failure_reason: "TIMEOUT",
    });
  });
  const before = await findMonitorState(db, monitor.id);
  const started = deferred();
  const finish = deferred();
  const execute = vi.fn<typeof executeHttpCheck>().mockImplementation(async () => {
    started.resolve();
    await finish.promise;
    return success;
  });
  await openWorker(execute);
  const job = await addCheck();
  let stateAfterChange: Awaited<ReturnType<typeof findMonitorState>>;
  try {
    await started.promise;
    if (change === "updated") await updateMonitor(db, monitor.user_id, monitor.id, { url: "https://example.com/new" });
    else if (change === "paused") await pauseMonitor(db, monitor.user_id, monitor.id);
    else if (change === "resumed") {
      await pauseMonitor(db, monitor.user_id, monitor.id);
      await resumeMonitor(db, monitor.user_id, monitor.id);
    } else if (change === "soft-deleted") await deleteMonitor(db, monitor.user_id, monitor.id);
    else await db.query("DELETE FROM monitors WHERE id = $1", [monitor.id]);
    stateAfterChange = await findMonitorState(db, monitor.id);
  } finally {
    finish.resolve();
  }
  const completed = await waitForState(job);
  const check = await findMonitorCheckBySlot(db, monitor.id, scheduledAt);
  const { rows: incidentHistory } = await db.query<Incident>("SELECT * FROM incidents WHERE monitor_id = $1", [monitor.id]);
  expect(await findMonitorState(db, monitor.id)).toEqual(stateAfterChange);
  if (change === "removed") {
    expect(completed.returnvalue).toEqual({ status: "missing" });
    expect(check).toBeNull();
    expect(incidentHistory).toEqual([]);
  } else {
    expect(completed.returnvalue).toEqual({ status: "historical" });
    expect(check).toMatchObject({ outbox_event_id: job.id, config_version: monitor.config_version });
    if (change === "updated" || change === "resumed") {
      expect(stateAfterChange).toMatchObject({ status: "UNKNOWN", consecutive_failures: 0, failure_streak_started_at: null });
    } else expect(stateAfterChange).toEqual(before);
    if (change === "paused") {
      expect(incidentHistory).toEqual([expect.objectContaining({ resolved_at: null, resolution_reason: null })]);
    } else {
      const reason = { updated: "CONFIGURATION_CHANGED", resumed: "MONITOR_RESUMED", "soft-deleted": "MONITOR_DELETED" }[change];
      expect(incidentHistory).toEqual([expect.objectContaining({ resolved_at: expect.any(Date), resolution_reason: reason })]);
    }
  }
});

test("rejects malicious or malformed job data and IDs without retries or HTTP", async () => {
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  await openWorker(execute);
  const jobs = await Promise.all([
    addCheck(payload({ scheduledAt: "2026-12-23T12:34:56.1234567Z" })),
    addCheck(payload(), { jobId: "not-an-outbox-event-id" }),
  ]);
  for (const job of jobs) {
    const failed = await waitForState(job, "failed");
    expect(failed.attemptsStarted).toBe(1);
    expect(failed.failedReason).toBe("Invalid monitoring job");
  }
  expect(execute).not.toHaveBeenCalled();
});

test("acknowledges security-policy rejections without recording downtime", async () => {
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue({ kind: "rejected", reason: "FORBIDDEN_DESTINATION" });
  await openWorker(execute);
  const completed = await waitForState(await addCheck());
  expect(completed.returnvalue).toEqual({ status: "rejected" });
  expect(completed.attemptsStarted).toBe(1);
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toBeNull();
});

test("does not run more HTTP checks than the configured concurrency", async () => {
  const started = deferred();
  const finish = deferred();
  let active = 0;
  let maxActive = 0;
  const execute = vi.fn<typeof executeHttpCheck>().mockImplementation(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    if (active === 2) started.resolve();
    await finish.promise;
    active--;
    return success;
  });
  await openWorker(execute, { concurrency: 2 });
  const jobs = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    addCheck(payload({ scheduledAt: `2026-12-23T12:34:5${index}.000Z` }))));
  try {
    await started.promise;
    expect(await queue.getActiveCount()).toBe(2);
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    finish.resolve();
  }
  await Promise.all(jobs.map((job) => waitForState(job)));
  expect(maxActive).toBe(2);
  expect(execute).toHaveBeenCalledTimes(6);
});

test("a second worker recovers a stalled job after the first worker's shutdown deadline", async () => {
  const started = deferred();
  const cancelled = deferred();
  const hanging = vi.fn<typeof executeHttpCheck>().mockImplementation(({ signal }) => new Promise((resolve) => {
    signal!.addEventListener("abort", () => {
      cancelled.resolve();
      resolve({ kind: "cancelled" });
    }, { once: true });
    started.resolve();
  }));
  const settings = { concurrency: 1, lockDuration: 600, stalledInterval: 150 };
  const first = await openWorker(hanging, settings);
  const job = await addCheck();
  await started.promise;
  expect(await drainMonitoringWorker(first.worker, first.running, first.interrupted, 50)).toBe(false);
  await cancelled.promise;
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toBeNull();

  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  const second = await openWorker(execute, settings);
  const completed = await waitForState(job);
  expect(completed.attemptsStarted).toBe(2);
  expect(completed.stalledCounter).toBe(1);
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({ worker_id: second.workerId });
});

test("a job retried after a committed result completes without another HTTP request or insert", async () => {
  const execute = vi.fn<typeof executeHttpCheck>().mockResolvedValue(success);
  await openWorker(execute, {}, (processor) => async (job, token, signal) => {
    const result = await processor(job, token, signal);
    if (result.status === "stored") {
      expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({ outbox_event_id: job.id });
      expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "UP", consecutive_successes: 1 });
      throw new Error("Simulated interruption before BullMQ acknowledgment");
    }
    return result;
  });
  const job = await addCheck(payload(), { backoff: { type: "exponential", delay: 25 } });
  const completed = await waitForState(job);
  expect(completed.returnvalue).toEqual({ status: "duplicate" });
  expect(completed.attemptsStarted).toBe(2);
  expect(execute).toHaveBeenCalledTimes(1);
  expect((await db.query("SELECT id FROM monitor_checks")).rowCount).toBe(1);
  expect(await findMonitorState(db, monitor.id)).toMatchObject({ status: "UP", consecutive_successes: 1 });
});

test("graceful shutdown drains the active job and leaves waiting jobs for another worker", async () => {
  const started = deferred();
  const finish = deferred();
  const execute = vi.fn<typeof executeHttpCheck>().mockImplementation(async () => {
    started.resolve();
    await finish.promise;
    return success;
  });
  const { worker, running, interrupted } = await openWorker(execute, { concurrency: 1 });
  const active = await addCheck();
  await started.promise;
  const waiting = await addCheck(payload({ scheduledAt: "2026-12-23T12:34:57.000Z" }));
  const paused = once(worker, "paused");
  const draining = drainMonitoringWorker(worker, running, interrupted, 3_000);
  try {
    await paused;
    expect(await active.getState()).toBe("active");
  } finally {
    finish.resolve();
  }
  expect(await draining).toBe(true);
  expect(interrupted.signal.aborted).toBe(false);
  expect(await active.getState()).toBe("completed");
  expect(await waiting.getState()).toBe("waiting");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(await findMonitorCheckBySlot(db, monitor.id, scheduledAt)).toMatchObject({ outbox_event_id: active.id });
});
