import { randomUUID } from "node:crypto";
import {
  ArchivedMonitorCheckError, createMonitorWithState, createUser, deleteExpiredDailyStatsBatch, findMonitorCheckBySlot,
  findMonitorAnalytics, findMonitorState, insertMonitorCheck, listMonitorDailyStats, tryAcquireRetentionLock, withTransaction,
  type CreateMonitorCheckInput, type Monitor,
} from "@argus/database";
import { CHECK_SCHEDULED } from "@argus/queue";
import supertest from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createMonitorProcessor } from "../../../monitor-worker/src/monitor.processor.js";
import { storeMonitorResult } from "../../../monitor-worker/src/monitor-result.service.js";
import { loadRetentionConfig } from "../../../scheduler/src/config/retention.env.js";
import { runRetention } from "../../../scheduler/src/retention.service.js";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const { db, schema } = api;
const now = new Date("2026-07-31T15:23:45.125Z");
const options = { now, rawDays: 30, aggregateDays: 90, batchSize: 1_000, maxBatches: 100 };
const archivedSlot = "2026-06-30T23:59:59.999999Z";
const rawBoundary = "2026-07-01T00:00:00.000000Z";
const aggregateBoundary = "2026-05-02";
let ownerId: string;
let monitor: Monitor;

beforeEach(async () => {
  await db.query("UPDATE monitor_check_retention SET archive_before = NULL WHERE singleton");
  const owner = await createUser(db, { name: "Retention Owner", email: "retention-owner@example.test" });
  ownerId = owner.id;
  monitor = await createMonitorWithState(db, ownerId, {
    name: "Homepage", url: "https://example.test/?token=private-fixture", failure_threshold: 1,
  });
});

afterEach(() => vi.useRealTimers());

function insertRaw(client: Parameters<typeof insertMonitorCheck>[0], target: Monitor, scheduled_at: string,
  overrides: Partial<CreateMonitorCheckInput> = {}) {
  const started_at = new Date(scheduled_at);
  return insertMonitorCheck(client, {
    monitor_id: target.id, outbox_event_id: randomUUID(), config_version: target.config_version, worker_id: "retention-test",
    scheduled_at, started_at, completed_at: new Date(started_at.getTime() + 25),
    is_success: true, status_code: 200, response_time_ms: 25, ...overrides,
  });
}

function seedRaw(target: Monitor, time: string, overrides?: Partial<CreateMonitorCheckInput>) {
  return withTransaction(db, (client) => insertRaw(client, target, time, overrides));
}

function stats(target = monitor) {
  return listMonitorDailyStats(db, ownerId, target.id, "2026-01-01", "2027-01-01");
}

async function cutoff() {
  const { rows: [row] } = await db.query<{ cutoff: string | null }>(
    "SELECT to_char(archive_before, 'YYYY-MM-DD') AS cutoff FROM monitor_check_retention WHERE singleton",
  );
  return row.cutoff;
}

async function seedDaily(day: string) {
  await db.query(
    `INSERT INTO monitor_daily_stats (monitor_id, bucket_date, total_checks, successful_checks, failed_checks,
       latency_sample_count, total_response_time_ms, min_response_time_ms, max_response_time_ms)
     VALUES ($1, $2, 1, 1, 0, 1, 20, 20, 20)`, [monitor.id, day],
  );
}

test("migration creates an open cutoff and the two retention indexes", async () => {
  expect(await cutoff()).toBeNull();
  const { rows } = await db.query<{ indexdef: string }>(
    "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN ($1, $2)",
    ["monitor_checks_retention_idx", "monitor_daily_stats_retention_idx"],
  );
  expect(rows.map(({ indexdef }) => indexdef)).toEqual(expect.arrayContaining([
    expect.stringMatching(/USING btree \(scheduled_at, id\)$/),
    expect.stringMatching(/USING btree \(bucket_date, monitor_id\)$/),
  ]));
});

test("aggregates multiple monitors and UTC days in bounded batches, preserving the cutoff slot", async () => {
  const other = await createMonitorWithState(db, ownerId, { name: "Other", url: "https://example.test/" });
  await seedRaw(monitor, "2026-06-29T23:59:59.999999Z", { response_time_ms: 60 });
  await seedRaw(monitor, "2026-06-30T02:00:00+02:00", { response_time_ms: null });
  await seedRaw(monitor, "2026-06-30T00:01:00Z", {
    is_success: false, error_type: "UNEXPECTED_STATUS", status_code: 503, response_time_ms: 5000,
  });
  await seedRaw(monitor, "2026-06-30T00:02:00Z", { response_time_ms: 100 });
  await seedRaw(monitor, archivedSlot, { response_time_ms: 350 });
  await seedRaw(other, "2026-06-30T00:03:00Z", { response_time_ms: null });
  await seedRaw(monitor, rawBoundary);
  const recent = "2026-07-31T01:00:00Z";
  await seedRaw(monitor, recent);

  expect(await runRetention(db, { ...options, batchSize: 2 })).toMatchObject({
    status: "complete", rawCutoff: "2026-07-01", aggregateCutoff: aggregateBoundary,
    batches: 3, processed: 6, aggregated: 6, rawDeleted: 6, dailyRowsDeleted: 0,
  });
  expect(await stats()).toMatchObject([
    { bucket_date: "2026-06-29", total_checks: "1", avg_response_time_ms: 60 },
    {
      bucket_date: "2026-06-30", total_checks: "4", successful_checks: "3", failed_checks: "1",
      latency_sample_count: "2", total_response_time_ms: "450", min_response_time_ms: 100, max_response_time_ms: 350,
      uptime_percentage: 75, avg_response_time_ms: 225,
    },
  ]);
  expect(await stats(other)).toMatchObject([{
    bucket_date: "2026-06-30", total_checks: "1", successful_checks: "1", latency_sample_count: "0",
    total_response_time_ms: "0", min_response_time_ms: null, max_response_time_ms: null, avg_response_time_ms: null,
  }]);
  expect(await findMonitorCheckBySlot(db, monitor.id, rawBoundary)).not.toBeNull();
  expect(await findMonitorCheckBySlot(db, monitor.id, recent)).not.toBeNull();
  expect(await findMonitorCheckBySlot(db, monitor.id, archivedSlot)).toBeNull();

  const stored = await stats();
  expect(await runRetention(db, options)).toMatchObject({ status: "complete", batches: 0, rawDeleted: 0 });
  expect(await stats()).toEqual(stored);
});

test("bounds aggregate deletion and retains expired days with unfinished raw rows", async () => {
  const unfinished = "2026-04-28";
  await seedDaily(unfinished);
  await seedDaily("2026-04-30");
  await seedDaily("2026-05-01");
  await seedDaily(aggregateBoundary);
  await seedRaw(monitor, unfinished + "T01:00:00Z");
  await seedRaw(monitor, unfinished + "T02:00:00Z");

  expect(await runRetention(db, { ...options, batchSize: 1, maxBatches: 1 })).toMatchObject({
    status: "batch_limit", rawDeleted: 1, dailyRowsDeleted: 0,
  });
  expect(await withTransaction(db, (client) => deleteExpiredDailyStatsBatch(client, aggregateBoundary, 1))).toBe(1);
  expect((await stats()).map(({ bucket_date, total_checks }) => [bucket_date, total_checks])).toEqual([
    [unfinished, "2"], ["2026-05-01", "1"], [aggregateBoundary, "1"],
  ]);

  expect(await runRetention(db, { ...options, batchSize: 1 })).toMatchObject({
    status: "complete", rawDeleted: 1, dailyRowsDeleted: 2, batches: 3,
  });
  expect(await stats()).toMatchObject([{ bucket_date: aggregateBoundary, total_checks: "1" }]);
});

test("rolls back aggregate changes when raw deletion fails and resumes the closed range", async () => {
  await seedDaily("2026-06-30");
  await seedRaw(monitor, archivedSlot);
  const before = await stats();
  await db.query(`CREATE FUNCTION reject_retention_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'isolated retention test failure'; END;
  $$`);
  await db.query(`CREATE TRIGGER reject_retention_delete BEFORE DELETE ON monitor_checks
    FOR EACH ROW EXECUTE FUNCTION reject_retention_delete()`);
  try {
    await expect(runRetention(db, options)).rejects.toMatchObject({ code: "P0001" });
    expect(await stats()).toEqual(before);
    expect(await findMonitorCheckBySlot(db, monitor.id, archivedSlot)).not.toBeNull();
    expect(await cutoff()).toBe("2026-07-01");
  } finally {
    await db.query("DROP TRIGGER reject_retention_delete ON monitor_checks");
    await db.query("DROP FUNCTION reject_retention_delete()");
  }

  expect(await runRetention(db, options)).toMatchObject({ rawDeleted: 1 });
  expect(await stats()).toMatchObject([{ total_checks: "2", latency_sample_count: "2", total_response_time_ms: "45" }]);
});

test("finishes a committed batch on interruption and never reopens the cutoff when retention increases", async () => {
  await seedRaw(monitor, "2026-06-30T01:00:00Z");
  await seedRaw(monitor, "2026-06-30T02:00:00Z");
  await seedRaw(monitor, archivedSlot);
  const controller = new AbortController();

  expect(await runRetention(db, {
    ...options, batchSize: 1, signal: controller.signal, onBatch: () => controller.abort(),
  })).toMatchObject({ status: "interrupted", batches: 1, rawDeleted: 1 });
  expect(await stats()).toMatchObject([{ total_checks: "1" }]);
  expect(await findMonitorCheckBySlot(db, monitor.id, archivedSlot)).not.toBeNull();
  await expect(seedRaw(monitor, "2026-06-30T13:00:00Z")).rejects.toBeInstanceOf(ArchivedMonitorCheckError);
  expect(await runRetention(db, { ...options, rawDays: 60 })).toMatchObject({ rawCutoff: "2026-07-01", rawDeleted: 2 });
  expect(await stats()).toMatchObject([{ total_checks: "3" }]);
});

test("uses one session lock across a run and skips a competing maintenance instance", async () => {
  await seedRaw(monitor, archivedSlot);
  const client = await db.connect();
  try {
    expect(await tryAcquireRetentionLock(client)).toBe(true);
    expect(await runRetention(db, options)).toEqual({ status: "busy" });
    expect(await cutoff()).toBeNull();
    expect(await findMonitorCheckBySlot(db, monitor.id, archivedSlot)).not.toBeNull();
  } finally {
    client.release(true);
  }
  expect(await runRetention(db, options)).toMatchObject({ rawDeleted: 1 });
});

test("shares the writer lock across monitors and closes the window after in-flight writes commit", async () => {
  const other = await createMonitorWithState(db, ownerId, { name: "Parallel", url: "https://example.test/" });
  let running: ReturnType<typeof runRetention> | undefined;
  try {
    await withTransaction(db, async (client) => {
      await insertRaw(client, monitor, archivedSlot);
      expect(await seedRaw(other, archivedSlot)).toMatchObject({ status: "inserted" });
      running = runRetention(db, options);
      await expect.poll(async () => {
        const { rows: [row] } = await db.query<{ waiting: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1
             AND wait_event_type = 'Lock' AND query LIKE 'UPDATE monitor_check_retention%') AS waiting`,
          [schema],
        );
        return row.waiting;
      }).toBe(true);
      expect(await cutoff()).toBeNull();
    });
  } finally {
    if (running) expect(await running).toMatchObject({ rawDeleted: 2 });
  }
  expect(await stats()).toMatchObject([{ total_checks: "1" }]);
  expect(await stats(other)).toMatchObject([{ total_checks: "1" }]);
});

const failedResult = {
  kind: "failed", startedAt: new Date("2026-06-30T23:59:59.999Z"), completedAt: new Date(rawBoundary),
  responseTimeMs: 1, statusCode: null, responseSizeBytes: null, isSuccess: false, errorType: "TIMEOUT",
  errorMessage: "fixture-private-error",
} as const;

function archiveJob() {
  return { id: randomUUID(), name: CHECK_SCHEDULED,
    data: { monitorId: monitor.id, scheduledAt: archivedSlot, configVersion: monitor.config_version } };
}

test("acknowledges old retried jobs and preserves state, incidents, notifications, and outbox history", async () => {
  const job = archiveJob();
  expect(await storeMonitorResult(db, {
    ...job.data, outboxEventId: job.id, workerId: "retention-worker-test", result: failedResult,
  }, new AbortController().signal)).toBe("stored");
  const beforeState = await findMonitorState(db, monitor.id);
  const snapshots = async () => Promise.all([
    db.query("SELECT * FROM incidents WHERE monitor_id = $1 ORDER BY id", [monitor.id]),
    db.query("SELECT * FROM notifications ORDER BY id"),
    db.query("SELECT * FROM outbox_events ORDER BY id"),
  ]).then((results) => results.map(({ rows }) => rows));
  const before = await snapshots();
  expect(before.map((rows) => rows.length)).toEqual([1, 1, 1]);
  await runRetention(db, options);

  const execute = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const processor = createMonitorProcessor({ db, workerId: "retention-worker-test", logger, execute,
    shutdownSignal: new AbortController().signal });
  expect(await processor(job)).toEqual({ status: "archived" });
  expect(await processor(job)).toEqual({ status: "archived" });
  expect(execute).not.toHaveBeenCalled();
  expect(logger.info).toHaveBeenCalledWith("Monitoring job skipped", { jobId: job.id, monitorId: monitor.id, reason: "archived" });
  expect(await findMonitorState(db, monitor.id)).toEqual(beforeState);
  expect(await snapshots()).toEqual(before);
  expect(await stats()).toMatchObject([{ total_checks: "1", failed_checks: "1" }]);
});

test("discards a completed HTTP result when the cutoff advances during execution", async () => {
  const job = archiveJob();
  const before = await findMonitorState(db, monitor.id);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const processor = createMonitorProcessor({
    db, workerId: "retention-worker-test", logger, shutdownSignal: new AbortController().signal,
    execute: async () => {
      await runRetention(db, options);
      return failedResult;
    },
  });
  expect(await processor(job)).toEqual({ status: "archived" });
  expect(logger.info).toHaveBeenCalledWith("Monitor check insert skipped", { jobId: job.id, monitorId: monitor.id, reason: "archived" });
  expect(await findMonitorState(db, monitor.id)).toEqual(before);
  expect(await findMonitorCheckBySlot(db, monitor.id, archivedSlot)).toBeNull();
  await expect(seedRaw(monitor, archivedSlot)).rejects.toBeInstanceOf(ArchivedMonitorCheckError);
});

test("previews candidate rows without closing the window, aggregating, or deleting", async () => {
  await seedDaily("2026-04-30");
  await seedRaw(monitor, "2026-06-30T01:00:00Z");
  await seedRaw(monitor, archivedSlot);
  const before = await stats();

  expect(await runRetention(db, { ...options, batchSize: 1, dryRun: true })).toMatchObject({
    status: "dry_run", rawCandidates: 1, rawCandidatesTruncated: true,
    dailyCandidates: 1, dailyCandidatesTruncated: false, rawDeleted: 0, dailyRowsDeleted: 0,
  });
  expect(await cutoff()).toBeNull();
  expect(await stats()).toEqual(before);
  expect((await db.query("SELECT id FROM monitor_checks")).rowCount).toBe(2);
});

test("rejects partially archived raw history while serving raw-only analytics", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  await seedRaw(monitor, "2026-07-29T11:00:00Z");
  await seedRaw(monitor, "2026-07-31T11:00:00Z");
  await runRetention(db, { ...options, rawDays: 1 });
  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  const auth = "Bearer " + await generateAccessToken(ownerId, 1);
  const endpoint = "/api/v1/monitors/" + monitor.id;
  const unavailable = { error: "raw_history_unavailable", available_from: "2026-07-30T00:00:00.000Z" };
  for (const path of ["/api/v1/checks", endpoint + "/checks"]) {
    await supertest(api.app).get(path).set("Authorization", auth).query({
      from: "2026-07-29T00:00:00Z", to: "2026-07-31T00:00:00Z",
    }).expect(422, unavailable);
    const retained = await supertest(api.app).get(path).set("Authorization", auth).query({
      from: "2026-07-30T00:00:00Z", to: now.toISOString(),
    }).expect(200);
    expect(retained.body.items).toHaveLength(1);
  }
  for (const path of [endpoint + "/analytics", "/api/v1/dashboard/overview"]) {
    const retained = await supertest(api.app).get(path).set("Authorization", auth).expect(200);
    expect(retained.body.summary ?? retained.body.check_summary).toMatchObject({
      total_checks: 1, latency_sample_count: 1, p95_response_time_ms: 25,
    });
  }
});

test("combines UTC rollups and raw checks exactly once while retention is between batches", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const foreign = await createUser(db, { name: "Other owner", email: "other-retention@example.test" });
  const foreignMonitor = await createMonitorWithState(db, foreign.id, { name: "Other", url: "https://example.test/" });
  await seedRaw(monitor, "2026-07-01T18:00:00Z", { response_time_ms: 900 });
  await seedRaw(monitor, "2026-07-02T00:00:00Z", { response_time_ms: 10 });
  await seedRaw(monitor, "2026-07-23T01:00:00Z", { response_time_ms: 20 });
  await seedRaw(monitor, "2026-07-23T02:00:00Z", {
    is_success: false, status_code: 503, error_type: "UNEXPECTED_STATUS", response_time_ms: 900,
  });
  await seedRaw(monitor, "2026-07-23T03:00:00Z", { response_time_ms: null });
  await seedRaw(foreignMonitor, "2026-07-23T04:00:00Z", { response_time_ms: 700 });
  await seedRaw(monitor, "2026-07-24T00:00:00Z", { response_time_ms: 100 });
  await seedRaw(monitor, "2026-07-31T14:00:00Z", { response_time_ms: 300 });
  await seedRaw(monitor, now.toISOString(), { response_time_ms: 800 });

  const defaults = loadRetentionConfig({});
  expect(await runRetention(db, { ...defaults, now, batchSize: 3, maxBatches: 1 })).toMatchObject({
    status: "batch_limit", rawDeleted: 3, rawCutoff: "2026-07-24", aggregateCutoff: aggregateBoundary,
  });
  expect(await stats()).toContainEqual(expect.objectContaining({ bucket_date: "2026-07-23", total_checks: "1" }));
  expect(await findMonitorCheckBySlot(db, monitor.id, "2026-07-23T02:00:00Z")).not.toBeNull();

  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  const auth = "Bearer " + await generateAccessToken(ownerId, 1);
  const analytics = () => supertest(api.app).get("/api/v1/monitors/" + monitor.id + "/analytics")
    .set("Authorization", auth).query({ range: "30d", bucket: "1h" }).expect(200);
  const dashboard = () => supertest(api.app).get("/api/v1/dashboard/overview")
    .set("Authorization", auth).query({ range: "30d" }).expect(200);
  const summary = {
    total_checks: 6, successful_checks: 5, failed_checks: 1, latency_sample_count: 4,
    avg_response_time_ms: 107.5, p95_response_time_ms: null,
  };
  const analyticsBefore = (await analytics()).body;
  const dashboardBefore = (await dashboard()).body;
  for (const response of [analyticsBefore, dashboardBefore]) {
    expect(response).toMatchObject({
      from: "2026-07-02T00:00:00.000Z", to: now.toISOString(), bucket: "1d",
      raw_available_from: "2026-07-24T00:00:00.000Z",
    });
    expect(response.summary ?? response.check_summary).toMatchObject(summary);
    const buckets = response.time_series as { bucket_start: string; total_checks: number }[];
    expect(buckets).toHaveLength(30);
    expect(buckets.reduce((total, row) => total + row.total_checks, 0)).toBe(6);
    expect(buckets.find((row) => row.bucket_start === "2026-07-23T00:00:00.000Z")).toMatchObject({
      total_checks: 3, successful_checks: 2, failed_checks: 1, avg_response_time_ms: 20,
    });
  }
  expect(analyticsBefore.summary).toMatchObject({
    uptime_percentage: 100 * 5 / 6, min_response_time_ms: 10, max_response_time_ms: 300,
    p50_response_time_ms: null, p99_response_time_ms: null,
  });
  expect(analyticsBefore.status_code_distribution).toBeNull();
  expect(analyticsBefore.time_series[21]).toMatchObject({ p95_response_time_ms: null });
  expect(analyticsBefore.time_series[22]).toMatchObject({ total_checks: 1, p95_response_time_ms: 100 });

  expect(await runRetention(db, { ...defaults, now })).toMatchObject({ rawDeleted: 3 });
  expect((await analytics()).body).toEqual(analyticsBefore);
  expect((await dashboard()).body).toEqual(dashboardBefore);

  const archived = await withTransaction(db, async (client) => {
    await client.query("SET LOCAL TIME ZONE 'America/New_York'");
    return findMonitorAnalytics(client, ownerId, monitor.id, {
      from: new Date("2026-07-01T12:00:00Z"), to: new Date("2026-07-23T18:00:00Z"), bucketSeconds: 3600,
    });
  });
  expect(archived).toMatchObject({
    from: "2026-07-02T00:00:00.000Z", to: "2026-07-23T00:00:00.000Z", bucket_seconds: 86400,
    summary: { total_checks: 1, avg_response_time_ms: 10, p95_response_time_ms: null },
  });
});
