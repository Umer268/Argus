import { randomUUID } from "node:crypto";
import {
  createMonitorWithState, createUser, insertMonitorCheck, softDeleteMonitor, withTransaction,
  type CreateMonitorCheckInput, type CreateMonitorInput, type DashboardTimeBucket, type IncidentResolutionReason,
  type MonitorStatus,
} from "@argus/database";
import supertest from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const { db } = api;
const path = "/api/v1/dashboard/overview";
const now = new Date("2026-03-09T08:17:42.125Z");
const minute = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});

afterEach(() => vi.useRealTimers());

async function makeOwner(email = "dashboard-owner@example.test") {
  const user = await createUser(db, { name: "Dashboard Owner", email });
  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  return { id: user.id, authorization: "Bearer " + await generateAccessToken(user.id, 1) };
}

function makeMonitor(ownerId: string, name: string, input: Partial<Pick<CreateMonitorInput, "is_active" | "url">> = {}) {
  return createMonitorWithState(db, ownerId, { name, url: "https://example.test/", ...input });
}

function dashboard(authorization?: string) {
  const request = supertest(api.app).get(path);
  return authorization ? request.set("Authorization", authorization) : request;
}

function minutesAgo(minutes: number): Date {
  return new Date(now.getTime() - minutes * minute);
}

function microsecondBefore(date: Date): string {
  return new Date(date.getTime() - 1).toISOString().slice(0, -1) + "999Z";
}

function preciseIso(date: Date): string {
  return date.toISOString().slice(0, -1) + "000Z";
}

function setState(monitorId: string, status: MonitorStatus, lastCheckedAt = minutesAgo(5)) {
  return db.query(
    `UPDATE monitor_states SET status = $2, last_checked_at = $3, last_response_time_ms = 45,
       last_status_code = 503 WHERE monitor_id = $1`,
    [monitorId, status, lastCheckedAt],
  );
}

function seedCheck(monitorId: string, scheduledAt: Date | string, overrides: Partial<CreateMonitorCheckInput> = {}) {
  const started_at = typeof scheduledAt === "string" ? new Date(scheduledAt) : scheduledAt;
  return withTransaction(db, (client) => insertMonitorCheck(client, {
    monitor_id: monitorId,
    outbox_event_id: randomUUID(),
    worker_id: "dashboard-worker-fixture",
    config_version: 1,
    scheduled_at: scheduledAt,
    started_at,
    completed_at: new Date(started_at.getTime() + 30),
    response_time_ms: 20,
    is_success: true,
    status_code: 200,
    ...overrides,
  }));
}

async function seedIncident(
  monitorId: string,
  detectedAt: Date,
  options: {
    id?: string;
    startedAt?: Date;
    resolvedAt?: Date;
    resolutionReason?: IncidentResolutionReason;
    failureReason?: string;
  } = {},
): Promise<string> {
  const {
    id = randomUUID(), startedAt = new Date(detectedAt.getTime() - minute), resolvedAt = null,
    resolutionReason = resolvedAt === null ? null : "RECOVERED", failureReason = "TIMEOUT",
  } = options;
  await db.query(
    `INSERT INTO incidents (id, monitor_id, config_version, started_at, detected_at, resolved_at, failure_reason, resolution_reason)
     VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
    [id, monitorId, startedAt, detectedAt, resolvedAt, failureReason, resolutionReason],
  );
  return id;
}

const emptyMonitorSummary = {
  total_monitors: 0, active_monitors: 0, paused_monitors: 0,
  up_monitors: 0, down_monitors: 0, suspect_monitors: 0, unknown_monitors: 0,
};
const emptyMetrics = {
  total_checks: 0, successful_checks: 0, failed_checks: 0, uptime_percentage: null, avg_response_time_ms: null,
};

test("requires a valid bearer token", async () => {
  await dashboard().expect(401, { error: "unauthorized" }).expect("WWW-Authenticate", "Bearer");
  await dashboard("Bearer invalid-token").expect(401, { error: "unauthorized" });
});

test("keeps monitor, incident, check, and bucket data scoped to the authenticated owner", async () => {
  const first = await makeOwner();
  const second = await makeOwner("dashboard-other@example.test");
  const own = await makeMonitor(first.id, "Own monitor");
  const foreign = await makeMonitor(second.id, "Other owner's monitor");
  await setState(own.id, "SUSPECT");
  await setState(foreign.id, "DOWN");
  await seedCheck(own.id, minutesAgo(6), { response_time_ms: 40 });
  await seedCheck(foreign.id, minutesAgo(6), { is_success: false, status_code: 503, error_type: "UNEXPECTED_STATUS" });
  const ownIncident = await seedIncident(own.id, minutesAgo(5));
  const foreignIncident = await seedIncident(foreign.id, minutesAgo(4));

  const { body } = await dashboard(first.authorization).expect(200).expect("Cache-Control", "no-store");
  expect(body.monitor_summary).toEqual({ ...emptyMonitorSummary, total_monitors: 1, active_monitors: 1, suspect_monitors: 1 });
  expect(body.check_summary).toMatchObject({ total_checks: 1, successful_checks: 1, avg_response_time_ms: 40 });
  expect(body.incident_summary).toEqual({ open_incidents: 1, opened_incidents: 1, recovered_incidents: 0 });
  expect(body.recent_incidents).toMatchObject([{ id: ownIncident, monitor_id: own.id }]);
  expect(body.monitors_requiring_attention).toMatchObject([{ monitor_id: own.id }]);
  expect(body.time_series.at(-1)).toMatchObject({ total_checks: 1, successful_checks: 1 });
  expect(JSON.stringify(body)).not.toContain(foreign.id);

  const other = await dashboard(second.authorization).expect(200);
  expect(other.body.recent_incidents).toMatchObject([{ id: foreignIncident, monitor_id: foreign.id }]);
  expect(other.body.check_summary).toMatchObject({ total_checks: 1, failed_checks: 1, uptime_percentage: 0 });
});

test("returns meaningful empty data for a new user, including 24 hourly buckets by default", async () => {
  const owner = await makeOwner();
  const { body } = await dashboard(owner.authorization).expect(200);
  expect(body).toMatchObject({
    range: "24h", from: minutesAgo(24 * 60).toISOString(), to: now.toISOString(),
    monitor_summary: emptyMonitorSummary,
    check_summary: { ...emptyMetrics, p95_response_time_ms: null, latency_sample_count: 0 },
    incident_summary: { open_incidents: 0, opened_incidents: 0, recovered_incidents: 0 },
    recent_incidents: [], monitors_requiring_attention: [],
  });
  expect(body.time_series).toHaveLength(24);
  expect(body.time_series[0]).toEqual({ bucket_start: body.from, ...emptyMetrics });
  expect(body.time_series.at(-1)).toEqual({ bucket_start: minutesAgo(60).toISOString(), ...emptyMetrics });
});

test("counts every active health state, treats missing state as unknown, and separates paused monitors", async () => {
  const owner = await makeOwner();
  for (const status of ["UP", "DOWN", "SUSPECT", "UNKNOWN"] as const) {
    const monitor = await makeMonitor(owner.id, status);
    await setState(monitor.id, status);
  }
  const missing = await makeMonitor(owner.id, "Missing state");
  await db.query("DELETE FROM monitor_states WHERE monitor_id = $1", [missing.id]);
  const paused = await makeMonitor(owner.id, "Paused", { is_active: false });
  await setState(paused.id, "DOWN");
  const deleted = await makeMonitor(owner.id, "Deleted");
  await setState(deleted.id, "DOWN");
  await softDeleteMonitor(db, owner.id, deleted.id);

  const { body } = await dashboard(owner.authorization).expect(200);
  expect(body.monitor_summary).toEqual({
    total_monitors: 6, active_monitors: 5, paused_monitors: 1,
    up_monitors: 1, down_monitors: 1, suspect_monitors: 1, unknown_monitors: 2,
  });
  expect(body.monitors_requiring_attention).toHaveLength(4);
  expect(body.monitors_requiring_attention).toContainEqual({
    monitor_id: missing.id, monitor_name: missing.name, status: "UNKNOWN",
    last_checked_at: null, last_response_time_ms: null, last_status_code: null,
  });
});

test("weights uptime and latency by recorded samples and keeps check and incident counts independent", async () => {
  const owner = await makeOwner();
  const active = await makeMonitor(owner.id, "Active");
  const paused = await makeMonitor(owner.id, "Paused", { is_active: false });
  const deleted = await makeMonitor(owner.id, "Deleted");
  await softDeleteMonitor(db, owner.id, deleted.id);

  await seedCheck(active.id, minutesAgo(40), { response_time_ms: 10 });
  await seedCheck(active.id, minutesAgo(45), {
    is_success: false, status_code: 503, error_type: "UNEXPECTED_STATUS", response_time_ms: 9_000,
  });
  for (const [index, response_time_ms] of [100, 200, 300, null].entries()) {
    await seedCheck(paused.id, minutesAgo(20 + index), { response_time_ms });
  }
  await seedCheck(deleted.id, minutesAgo(25), {
    is_success: false, status_code: 503, error_type: "UNEXPECTED_STATUS", response_time_ms: 4_000,
  });
  for (const age of [150, 120, 90]) {
    await seedIncident(active.id, minutesAgo(age), { resolvedAt: minutesAgo(age - 10) });
  }
  await seedIncident(paused.id, minutesAgo(25));

  const { body } = await dashboard(owner.authorization).expect(200);
  expect(body.check_summary).toMatchObject({
    total_checks: 6, successful_checks: 5, failed_checks: 1, latency_sample_count: 4, avg_response_time_ms: 152.5,
  });
  expect(body.check_summary.uptime_percentage).toBeCloseTo(100 * 5 / 6);
  expect(body.check_summary.p95_response_time_ms).toBeCloseTo(285);
  expect(body.incident_summary).toEqual({ open_incidents: 1, opened_incidents: 4, recovered_incidents: 3 });
  expect(body.time_series.at(-1)).toEqual({
    bucket_start: minutesAgo(60).toISOString(), total_checks: 6, successful_checks: 5, failed_checks: 1,
    uptime_percentage: body.check_summary.uptime_percentage, avg_response_time_ms: 152.5,
  });
});

test("counts old open incidents, uses detection for opens, and counts only recoveries inside the window", async () => {
  const owner = await makeOwner();
  const live = await makeMonitor(owner.id, "Old open");
  const monitor = await makeMonitor(owner.id, "Incident history");
  const deleted = await makeMonitor(owner.id, "Deleted");
  const from = minutesAgo(24 * 60);

  await seedIncident(live.id, minutesAgo(3 * 24 * 60));
  await seedIncident(monitor.id, from, { startedAt: minutesAgo(25 * 60), resolvedAt: minutesAgo(23 * 60) });
  await seedIncident(monitor.id, minutesAgo(2 * 24 * 60), { resolvedAt: from });
  await seedIncident(monitor.id, minutesAgo(90), { resolvedAt: minutesAgo(80), resolutionReason: "CONFIGURATION_CHANGED" });
  await seedIncident(monitor.id, minutesAgo(60), { resolvedAt: minutesAgo(50), resolutionReason: "MONITOR_RESUMED" });
  await seedIncident(monitor.id, minutesAgo(30), { resolvedAt: now });
  await seedIncident(monitor.id, now, { resolvedAt: now });
  await seedIncident(deleted.id, minutesAgo(40), { resolvedAt: minutesAgo(20) });
  await seedIncident(deleted.id, minutesAgo(10));
  await softDeleteMonitor(db, owner.id, deleted.id);

  const { body } = await dashboard(owner.authorization).expect(200);
  expect(body.incident_summary).toEqual({ open_incidents: 1, opened_incidents: 4, recovered_incidents: 2 });
  expect(JSON.stringify(body.recent_incidents)).not.toContain(deleted.id);
});

test("returns the five most recently detected incidents with a deterministic ID tiebreaker", async () => {
  const owner = await makeOwner();
  const monitors = [await makeMonitor(owner.id, "First"), await makeMonitor(owner.id, "Second")];
  const ids: string[] = [];
  for (const [index, age] of [120, 60, 40, 30, 20, 10, 10].entries()) {
    ids.push(await seedIncident(monitors[index % 2].id, minutesAgo(age), {
      id: "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
      resolvedAt: index === 6 ? undefined : minutesAgo(age - 1),
    }));
  }

  const { body } = await dashboard(owner.authorization).expect(200);
  expect(body.recent_incidents.map(({ id }: { id: string }) => id)).toEqual(ids.slice(-5).reverse());
  expect(body.recent_incidents[0]).toEqual({
    id: ids[6], monitor_id: monitors[0].id, monitor_name: monitors[0].name,
    started_at: preciseIso(minutesAgo(11)), detected_at: preciseIso(minutesAgo(10)), resolved_at: null,
    status: "OPEN", failure_reason: "TIMEOUT", resolution_reason: null,
  });
  expect(body.recent_incidents[1]).toMatchObject({
    status: "CLOSED", resolved_at: preciseIso(minutesAgo(9)), resolution_reason: "RECOVERED",
  });
});

test("prioritizes down, suspect, then unknown monitors and limits the list to ten", async () => {
  const owner = await makeOwner();
  const older = await makeMonitor(owner.id, "Older down");
  const sameTime = [await makeMonitor(owner.id, "Down 1"), await makeMonitor(owner.id, "Down 2")];
  await setState(older.id, "DOWN", minutesAgo(120));
  for (const monitor of sameTime) await setState(monitor.id, "DOWN", minutesAgo(60));
  const suspect = await makeMonitor(owner.id, "Recent suspect");
  await setState(suspect.id, "SUSPECT", minutesAgo(2));
  const unknownIds: string[] = [];
  for (let i = 0; i < 8; i++) unknownIds.push((await makeMonitor(owner.id, "Unknown " + i)).id);
  const up = await makeMonitor(owner.id, "Up");
  await setState(up.id, "UP");
  const paused = await makeMonitor(owner.id, "Paused", { is_active: false });
  await setState(paused.id, "DOWN");
  const deleted = await makeMonitor(owner.id, "Deleted");
  await setState(deleted.id, "DOWN");
  await softDeleteMonitor(db, owner.id, deleted.id);

  const { body } = await dashboard(owner.authorization).expect(200);
  const downIds = sameTime.map(({ id }) => id).sort();
  expect(body.monitors_requiring_attention.map(({ monitor_id }: { monitor_id: string }) => monitor_id)).toEqual([
    ...downIds, older.id, suspect.id, ...unknownIds.sort().slice(0, 6),
  ]);
  expect(body.monitors_requiring_attention[0]).toMatchObject({
    status: "DOWN", last_checked_at: preciseIso(minutesAgo(60)), last_response_time_ms: 45, last_status_code: 503,
  });
});

test("aggregates global UTC buckets by scheduled time, including from and excluding to", async () => {
  const owner = await makeOwner();
  const first = await makeMonitor(owner.id, "First");
  const second = await makeMonitor(owner.id, "Second");
  const from = minutesAgo(24 * 60);
  await seedCheck(first.id, microsecondBefore(from));
  await seedCheck(first.id, from, { response_time_ms: 100 });
  await seedCheck(second.id, minutesAgo(24 * 60 - 2), {
    is_success: false, status_code: null, error_type: "TIMEOUT", response_time_ms: 600,
  });
  await seedCheck(second.id, microsecondBefore(now), { response_time_ms: 300 });
  await seedCheck(second.id, now, { response_time_ms: 700 });

  const { body } = await dashboard(owner.authorization).expect(200);
  const series: DashboardTimeBucket[] = body.time_series;
  expect(series[0]).toEqual({
    bucket_start: from.toISOString(), total_checks: 2, successful_checks: 1, failed_checks: 1,
    uptime_percentage: 50, avg_response_time_ms: 100,
  });
  expect(series[1]).toEqual({ bucket_start: minutesAgo(23 * 60).toISOString(), ...emptyMetrics });
  expect(series.at(-1)).toEqual({
    bucket_start: minutesAgo(60).toISOString(), total_checks: 1, successful_checks: 1, failed_checks: 0,
    uptime_percentage: 100, avg_response_time_ms: 300,
  });
  expect(series.filter(({ total_checks }) => total_checks === 0)).toHaveLength(22);
  expect(series.reduce((total, { total_checks }) => total + total_checks, 0)).toBe(body.check_summary.total_checks);
});

test.each([
  ["7d", 7, 168, 60], ["30d", 30, 30, 24 * 60],
] as const)("uses the expected UTC bucket size for %s", async (range, days, count, bucketMinutes) => {
  const owner = await makeOwner();
  const { body } = await dashboard(owner.authorization).query({ range }).expect(200);
  expect(body.range).toBe(range);
  expect(body.from).toBe(minutesAgo(days * 24 * 60).toISOString());
  expect(body.time_series).toHaveLength(count);
  expect(body.time_series.at(-1).bucket_start).toBe(minutesAgo(bucketMinutes).toISOString());
});

test("returns the last hour of checks in five-minute buckets", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id, "Hourly view");
  await seedCheck(monitor.id, microsecondBefore(minutesAgo(60)), { response_time_ms: 500 });
  await seedCheck(monitor.id, minutesAgo(60), { response_time_ms: 100 });
  await seedCheck(monitor.id, minutesAgo(5), { response_time_ms: 300 });

  const { body } = await dashboard(owner.authorization).query({ range: "1h" }).expect(200);
  expect(body).toMatchObject({
    range: "1h", bucket: "5m", from: minutesAgo(60).toISOString(), to: now.toISOString(),
    check_summary: { total_checks: 2, avg_response_time_ms: 200 },
  });
  expect(body.time_series).toHaveLength(12);
  expect(body.time_series[0]).toMatchObject({ bucket_start: minutesAgo(60).toISOString(), avg_response_time_ms: 100 });
  expect(body.time_series.at(-1)).toMatchObject({ bucket_start: minutesAgo(5).toISOString(), avg_response_time_ms: 300 });
});

test("rejects unsupported ranges, repeated ranges, and unknown query fields", async () => {
  const owner = await makeOwner();
  for (const query of ["range=2h", "range=24H", "range=24h&range=7d", "bucket=1h", "user_id=other"]) {
    const { body } = await dashboard(owner.authorization).query(query).expect(400);
    expect(body.error).toBe("invalid_request_query");
  }
});

test("projects only safe incident and attention fields and never exposes stored diagnostics or monitor URLs", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id, "Safe label", { url: "https://example.test/?token=private-monitor-token" });
  await setState(monitor.id, "DOWN");
  const incident = await seedIncident(monitor.id, minutesAgo(5), {
    failureReason: "Authorization: Bearer private-header-token",
  });

  const response = await dashboard(owner.authorization).expect(200);
  expect(response.text).not.toContain("private-monitor-token");
  expect(response.text).not.toContain("private-header-token");
  expect(response.body.recent_incidents).toEqual([{
    id: incident, monitor_id: monitor.id, monitor_name: monitor.name, started_at: preciseIso(minutesAgo(6)),
    detected_at: preciseIso(minutesAgo(5)), resolved_at: null, status: "OPEN", failure_reason: "UNKNOWN", resolution_reason: null,
  }]);
  expect(response.body.monitors_requiring_attention).toEqual([{
    monitor_id: monitor.id, monitor_name: monitor.name, status: "DOWN", last_checked_at: preciseIso(minutesAgo(5)),
    last_response_time_ms: 45, last_status_code: 503,
  }]);
});
