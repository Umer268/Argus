import { randomUUID } from "node:crypto";
import {
  createMonitorWithState, createUser, findMonitorAnalytics, insertMonitorCheck, withTransaction,
  type CreateMonitorCheckInput, type MonitorAnalyticsBucket,
} from "@argus/database";
import supertest from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const { db } = api;
const now = new Date("2026-03-09T08:17:42.125Z");
const minute = 60_000;
const day = 24 * 60 * minute;
const monitorsPath = "/api/v1/monitors";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});

afterEach(() => vi.useRealTimers());

async function makeOwner(email = "analytics-owner@example.test") {
  const user = await createUser(db, { name: "Analytics Owner", email });
  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  return { id: user.id, authorization: "Bearer " + await generateAccessToken(user.id, 1) };
}

function makeMonitor(ownerId: string) {
  return createMonitorWithState(db, ownerId, { name: "Analytics Monitor", url: "https://example.test/" });
}

async function makeFixture() {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  return { owner, monitor };
}

function analyticsRequest(monitorId: string, authorization?: string) {
  const request = supertest(api.app).get(monitorsPath + "/" + monitorId + "/analytics");
  return authorization ? request.set("Authorization", authorization) : request;
}

function minutesAgo(minutes: number): Date {
  return new Date(now.getTime() - minutes * minute);
}

function seedCheck(monitorId: string, scheduledAt: string | Date, overrides: Partial<CreateMonitorCheckInput> = {}) {
  const started_at = typeof scheduledAt === "string" ? new Date(scheduledAt) : scheduledAt;
  return withTransaction(db, (client) => insertMonitorCheck(client, {
    monitor_id: monitorId,
    scheduled_at: scheduledAt,
    outbox_event_id: randomUUID(),
    worker_id: "analytics-worker-fixture",
    config_version: 1,
    started_at,
    completed_at: new Date(started_at.getTime() + 20),
    is_success: true,
    status_code: 200,
    response_time_ms: 20,
    ...overrides,
  }));
}

const emptyLatency = {
  latency_sample_count: 0,
  avg_response_time_ms: null,
  min_response_time_ms: null,
  max_response_time_ms: null,
  p50_response_time_ms: null,
  p95_response_time_ms: null,
  p99_response_time_ms: null,
};

test("requires authentication", async () => {
  await analyticsRequest(randomUUID()).expect(401, { error: "unauthorized" }).expect("WWW-Authenticate", "Bearer");
  await analyticsRequest(randomUUID(), "Bearer invalid-token").expect(401, { error: "unauthorized" });
});

test("returns 404 for a foreign or unknown monitor and does not expose its results", async () => {
  const { owner, monitor } = await makeFixture();
  const other = await makeOwner("analytics-other@example.test");
  const foreign = await makeMonitor(other.id);
  await seedCheck(monitor.id, minutesAgo(10));
  await seedCheck(foreign.id, minutesAgo(10), { response_time_ms: 900 });

  await analyticsRequest(monitor.id, other.authorization).expect(404, { error: "monitor_not_found" });
  await analyticsRequest(randomUUID(), owner.authorization).expect(404, { error: "monitor_not_found" });
  const response = await analyticsRequest(monitor.id, owner.authorization).expect(200).expect("Cache-Control", "no-store");
  expect(response.body.summary).toMatchObject({ total_checks: 1, avg_response_time_ms: 20 });
});

test("defaults to 24h of hourly buckets and returns null metrics for empty history", async () => {
  const { owner, monitor } = await makeFixture();
  const { body } = await analyticsRequest(monitor.id, owner.authorization).expect(200);
  expect(body).toMatchObject({
    monitor_id: monitor.id, range: "24h", bucket: "1h", to: now.toISOString(), from: minutesAgo(24 * 60).toISOString(),
    status_code_distribution: [],
    summary: { total_checks: 0, successful_checks: 0, failed_checks: 0, uptime_percentage: null, ...emptyLatency },
  });
  expect(body.time_series).toHaveLength(24);
  expect(body.time_series[0]).toEqual({
    bucket_start: body.from, total_checks: 0, successful_checks: 0, failed_checks: 0,
    uptime_percentage: null, avg_response_time_ms: null, p95_response_time_ms: null,
  });
  expect(body.time_series.at(-1).bucket_start).toBe(minutesAgo(60).toISOString());
});

test.each([
  ["1h", "5m", 12], ["7d", "1h", 168], ["30d", "1d", 30],
] as const)("uses the expected buckets for %s", async (range, bucket, count) => {
  const { owner, monitor } = await makeFixture();
  const response = await analyticsRequest(monitor.id, owner.authorization).query({ range }).expect(200);
  expect(response.body.bucket).toBe(bucket);
  expect(response.body.time_series).toHaveLength(count);
});

test("reports 100 percent observed uptime when all recorded checks succeed", async () => {
  const { owner, monitor } = await makeFixture();
  await seedCheck(monitor.id, minutesAgo(10), { response_time_ms: 50 });
  await seedCheck(monitor.id, minutesAgo(8), { response_time_ms: 150 });
  const { body } = await analyticsRequest(monitor.id, owner.authorization).query({ range: "1h" }).expect(200);
  expect(body.summary).toEqual({
    total_checks: 2, successful_checks: 2, failed_checks: 0, uptime_percentage: 100,
    avg_response_time_ms: 100, min_response_time_ms: 50, max_response_time_ms: 150,
    p50_response_time_ms: 100, p95_response_time_ms: 145, p99_response_time_ms: 149, latency_sample_count: 2,
  });
  expect(body.status_code_distribution).toEqual([{ status_code: 200, count: 2 }]);
  expect(body.time_series.filter((bucket: MonitorAnalyticsBucket) => bucket.total_checks === 0)).toHaveLength(11);
  expect(body.time_series.at(-2)).toMatchObject({
    total_checks: 2, successful_checks: 2, failed_checks: 0, uptime_percentage: 100,
    avg_response_time_ms: 100, p95_response_time_ms: 145,
  });
});

test("reports zero uptime and null latency when all checks fail, including timeouts without HTTP status", async () => {
  const { owner, monitor } = await makeFixture();
  await seedCheck(monitor.id, minutesAgo(12), {
    is_success: false, error_type: "UNEXPECTED_STATUS", status_code: 503, response_time_ms: 900,
  });
  await seedCheck(monitor.id, minutesAgo(11), {
    is_success: false, error_type: "TIMEOUT", status_code: null, response_time_ms: null,
  });
  const { body } = await analyticsRequest(monitor.id, owner.authorization).query({ range: "1h" }).expect(200);

  expect(body.summary).toEqual({
    total_checks: 2, successful_checks: 0, failed_checks: 2, uptime_percentage: 0, ...emptyLatency,
  });
  expect(body.status_code_distribution).toEqual([{ status_code: 503, count: 1 }, { status_code: null, count: 1 }]);
  expect(body.time_series.at(-3)).toMatchObject({
    total_checks: 2, successful_checks: 0, failed_checks: 2, uptime_percentage: 0,
    avg_response_time_ms: null, p95_response_time_ms: null,
  });
});

test("uses all results for observed uptime and only successful measured results for latency percentiles", async () => {
  const { owner, monitor } = await makeFixture();
  for (const [index, response_time_ms] of [100, 200, 300, 400, null].entries()) {
    await seedCheck(monitor.id, minutesAgo(55 - index * 5), { response_time_ms });
  }
  await seedCheck(monitor.id, minutesAgo(30), {
    is_success: false, error_type: "UNEXPECTED_STATUS", status_code: 500, response_time_ms: 50_000,
  });
  await seedCheck(monitor.id, minutesAgo(25), {
    is_success: false, error_type: "TIMEOUT", status_code: null, response_time_ms: null,
  });

  const { body } = await analyticsRequest(monitor.id, owner.authorization).query({ range: "1h" }).expect(200);
  expect(body.summary).toMatchObject({
    total_checks: 7, successful_checks: 5, failed_checks: 2, latency_sample_count: 4,
    avg_response_time_ms: 250, min_response_time_ms: 100, max_response_time_ms: 400, p50_response_time_ms: 250,
  });
  expect(body.summary.uptime_percentage).toBeCloseTo(100 * 5 / 7);
  expect(body.summary.p95_response_time_ms).toBeCloseTo(385);
  expect(body.summary.p99_response_time_ms).toBeCloseTo(397);
  expect(body.status_code_distribution).toEqual([
    { status_code: 200, count: 5 }, { status_code: 500, count: 1 }, { status_code: null, count: 1 },
  ]);
  const buckets: MonitorAnalyticsBucket[] = body.time_series;
  expect(buckets.reduce((total, { total_checks }) => total + total_checks, 0)).toBe(body.summary.total_checks);
  expect(buckets.find(({ bucket_start }) => bucket_start === minutesAgo(35).toISOString())).toMatchObject({
    total_checks: 1, successful_checks: 1, uptime_percentage: 100, avg_response_time_ms: null, p95_response_time_ms: null,
  });
});

test("includes the from boundary and excludes the to boundary using scheduled_at", async () => {
  const { owner, monitor } = await makeFixture();
  const from = minutesAgo(60);
  const justBefore = (date: Date) => new Date(date.getTime() - 1).toISOString().slice(0, -1) + "999Z";
  await seedCheck(monitor.id, justBefore(from));
  await seedCheck(monitor.id, from);
  await seedCheck(monitor.id, justBefore(now), {
    is_success: false, error_type: "UNEXPECTED_STATUS", status_code: 503,
  });
  await seedCheck(monitor.id, now);
  await seedCheck(monitor.id, new Date(now.getTime() + 1));

  const { body } = await analyticsRequest(monitor.id, owner.authorization).query({ range: "1h" }).expect(200);
  expect(body).toMatchObject({ from: from.toISOString(), to: now.toISOString() });
  expect(body.summary).toMatchObject({ total_checks: 2, successful_checks: 1, failed_checks: 1, uptime_percentage: 50 });
  expect(body.time_series[0]).toMatchObject({ total_checks: 1, successful_checks: 1 });
  expect(body.time_series.at(-1)).toMatchObject({ total_checks: 1, failed_checks: 1 });
});

test("groups UTC day buckets consistently across a daylight-saving transition", async () => {
  const { owner, monitor } = await makeFixture();
  await seedCheck(monitor.id, "2026-03-08T08:17:42.124999Z", { response_time_ms: 10 });
  await seedCheck(monitor.id, "2026-03-08T04:17:42.125000-04:00", { response_time_ms: 20 });
  await seedCheck(monitor.id, "2026-03-08T09:17:42.125000Z", { response_time_ms: 40 });
  const { body } = await analyticsRequest(monitor.id, owner.authorization).query({ range: "30d" }).expect(200);
  expect(body.time_series.slice(-2)).toEqual([
    {
      bucket_start: "2026-03-07T08:17:42.125Z", total_checks: 1, successful_checks: 1, failed_checks: 0,
      uptime_percentage: 100, avg_response_time_ms: 10, p95_response_time_ms: 10,
    },
    {
      bucket_start: "2026-03-08T08:17:42.125Z", total_checks: 2, successful_checks: 2, failed_checks: 0,
      uptime_percentage: 100, avg_response_time_ms: 30, p95_response_time_ms: 39,
    },
  ]);

  const nonUtc = await withTransaction(db, async (client) => {
    await client.query("SET LOCAL TIME ZONE 'America/New_York'");
    return findMonitorAnalytics(client, owner.id, monitor.id, {
      from: new Date(now.getTime() - 30 * day), to: now, bucketSeconds: day / 1_000,
    });
  });
  expect(nonUtc?.time_series).toEqual(body.time_series);
});

test("includes soft-deleted history across monitor configuration versions", async () => {
  const { owner, monitor } = await makeFixture();
  await seedCheck(monitor.id, minutesAgo(20), { config_version: 1, status_code: 200 });
  const path = monitorsPath + "/" + monitor.id;
  await supertest(api.app).patch(path).set("Authorization", owner.authorization).send({ expected_status: 204 }).expect(200);
  await seedCheck(monitor.id, minutesAgo(10), { config_version: 2, status_code: 204 });
  await supertest(api.app).delete(path).set("Authorization", owner.authorization).expect(204);

  const { body } = await analyticsRequest(monitor.id, owner.authorization).expect(200);
  expect(body.summary).toMatchObject({ total_checks: 2, successful_checks: 2 });
  expect(body.status_code_distribution).toEqual([{ status_code: 200, count: 1 }, { status_code: 204, count: 1 }]);
  await analyticsRequest(monitor.id, (await makeOwner("analytics-foreign@example.test")).authorization).expect(404);
});

test("validates range, bucket, and monitor ID and enforces the 720-bucket maximum", async () => {
  const { owner, monitor } = await makeFixture();
  await analyticsRequest("invalid-id", owner.authorization).expect(400, {
    error: "invalid_request_params", details: [{ field: "monitorId", code: "invalid_format" }],
  });
  for (const query of ["range=2h", "bucket=0m", "range=1h&range=24h", "bucket=1h&bucket=1d", "owner_id=anything"]) {
    const response = await analyticsRequest(monitor.id, owner.authorization).query(query).expect(400);
    expect(response.body.error).toBe("invalid_request_query");
  }
  await analyticsRequest(monitor.id, owner.authorization).query({ range: "30d", bucket: "30m" })
    .expect(400, { error: "invalid_request_query", details: [{ field: "bucket", code: "custom" }] });
  const { body } = await analyticsRequest(monitor.id, owner.authorization).query({ range: "30d", bucket: "1h" }).expect(200);
  expect(body.time_series).toHaveLength(720);
  expect(body.time_series[0].bucket_start).toBe(body.from);
  expect(body.time_series.at(-1).bucket_start).toBe(minutesAgo(60).toISOString());
});
