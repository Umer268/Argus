import { randomUUID } from "node:crypto";
import { createMonitorWithState, findMonitorState, type Monitor } from "@argus/database";
import supertest from "supertest";
import { expect, test } from "vitest";
import type { CreateMonitorBody } from "../../src/modules/monitor/monitor.schemas.js";
import { authPath, createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const monitorsPath = "/api/v1/monitors";
const monitorInput = { name: "Homepage", url: "https://example.test/" };
const unavailableMonitorId = "9894d820-ea0b-4ced-96b3-1f511881d7ef";
const checkedAt = new Date("2025-01-01T00:00:00.000Z");
const memberEndpoints = [
  ["get", ""],
  ["patch", ""],
  ["post", "/pause"],
  ["post", "/resume"],
  ["delete", ""],
] as const;
const endpoints = [
  ["post", ""],
  ["get", ""],
  ...memberEndpoints.map(([method, action]) => [method, `/${unavailableMonitorId}${action}`] as const),
] as const;

async function signUp(email = "monitor-owner@example.test") {
  const credentials = { email, password: "synthetic-monitor-api-password" };
  await api.createPasswordUser({ name: "Monitor Owner", ...credentials });
  const { body } = await api.post("/login", { body: credentials }).expect(200);
  return { user: body.user, authorization: `Bearer ${body.accessToken}` };
}

function createMonitor(authorization: string, input: Partial<CreateMonitorBody> = {}) {
  return supertest(api.app).post(monitorsPath).set("Authorization", authorization)
    .send({ ...monitorInput, ...input }).expect(201);
}

async function readMonitorRecord(monitorId: string) {
  const { rows } = await api.db.query<Monitor>("SELECT * FROM monitors WHERE id = $1", [monitorId]);
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function recordFailedCheck(monitorId: string) {
  await api.db.query(
    `UPDATE monitor_states SET status = 'DOWN', consecutive_failures = 3, consecutive_successes = 1,
       last_response_time_ms = 125, last_status_code = 503,
       last_processed_at = $2, last_checked_at = $2, updated_at = $2 WHERE monitor_id = $1`,
    [monitorId, checkedAt],
  );
}

test.each(endpoints)("requires a valid bearer token for %s %s", async (method, suffix) => {
  const url = monitorsPath + suffix;
  await supertest(api.app)[method](url).expect(401, { error: "unauthorized" }).expect("WWW-Authenticate", "Bearer");
  await supertest(api.app)[method](url).set("Authorization", "Bearer invalid-token")
    .expect(401, { error: "unauthorized" });
});

test("rejects invalid and malformed bodies and owner fields before creating or updating a monitor", async () => {
  const { authorization } = await signUp();
  const http = supertest(api.app);
  const monitorPath = `${monitorsPath}/${randomUUID()}`;

  await http.post(monitorsPath).set("Authorization", authorization).send({ ...monitorInput, method: "POST" })
    .expect(400, { error: "invalid_request_body", details: [{ field: "method", code: "invalid_value" }] });
  await http.post(monitorsPath).set("Authorization", authorization).send({ ...monitorInput, user_id: randomUUID() })
    .expect(400, { error: "invalid_request_body", details: [{ field: null, code: "unrecognized_keys" }] });
  await http.post(monitorsPath).set("Authorization", authorization).send({ ...monitorInput, url: "ftp://example.test/" })
    .expect(400, { error: "invalid_request_body", details: [{ field: "url", code: "custom" }] });
  await http.post(monitorsPath).set("Authorization", authorization).send({ ...monitorInput, name: "Invalid\u0000name" })
    .expect(400, { error: "invalid_request_body", details: [{ field: "name", code: "custom" }] });
  await http.post(monitorsPath).set("Authorization", authorization).type("json").send('{"name":')
    .expect(400, { error: "invalid_request_body" });
  await http.patch(monitorPath).set("Authorization", authorization).send({})
    .expect(400, { error: "invalid_request_body", details: [{ field: null, code: "custom" }] });
  await http.patch(monitorPath).set("Authorization", authorization).send({ is_active: false }).expect(400);
  for (const action of ["pause", "resume"]) {
    await http.post(`${monitorPath}/${action}`).set("Authorization", authorization).send({ is_active: true }).expect(400);
  }
  expect((await api.db.query("SELECT id FROM monitors")).rowCount).toBe(0);
});

test("validates monitor IDs on every member endpoint and rejects malformed URL encoding", async () => {
  const { authorization } = await signUp();
  for (const [method, action] of memberEndpoints) {
    await supertest(api.app)[method](`${monitorsPath}/not-a-uuid${action}`).set("Authorization", authorization)
      .expect(400, { error: "invalid_request_params", details: [{ field: "monitorId", code: "invalid_format" }] });
  }
  await supertest(api.app).get(`${monitorsPath}/%ZZ`).set("Authorization", authorization)
    .expect(400, { error: "invalid_request_params" });
});

test("rejects invalid, repeated and unexpected pagination parameters", async () => {
  const { authorization } = await signUp();
  for (const query of ["limit=0", "limit=1&limit=2", "offset=-1", "offset=1.25", "user_id=another-user"]) {
    const { body } = await supertest(api.app).get(`${monitorsPath}?${query}`).set("Authorization", authorization)
      .expect(400);
    expect(body.error).toBe("invalid_request_query");
  }
});

test("enforces the per-owner limit across concurrent creates and counts paused monitors", async () => {
  const { user, authorization } = await signUp();
  for (let index = 0; index < 19; index++) {
    await createMonitorWithState(api.db, user.id, { ...monitorInput, is_active: false });
  }
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    supertest(api.app).post(monitorsPath).set("Authorization", authorization).send(monitorInput),
  ));
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409, 409, 409]);
  for (const result of results.filter(({ status }) => status === 409)) {
    expect(result.body).toEqual({ error: "monitor_limit_reached", limit: 20 });
  }
  const { rows: [count] } = await api.db.query<{ total: number }>(
    "SELECT count(*)::int AS total FROM monitors WHERE user_id = $1 AND deleted_at IS NULL", [user.id],
  );
  expect(count.total).toBe(20);

  const other = await signUp("other-monitor-owner@example.test");
  await createMonitor(other.authorization);
  const created = results.find(({ status }) => status === 201)!;
  await supertest(api.app).delete(monitorsPath + "/" + created.body.id).set("Authorization", authorization).expect(204);
  await createMonitor(authorization);
});

test("creates an owned monitor and exactly one initial state with defaults and ISO timestamps", async () => {
  const { authorization, user } = await signUp();
  const { body: monitor } = await createMonitor(authorization, { name: " Homepage " });
  expect(monitor).toEqual({
    ...monitorInput,
    id: expect.any(String),
    user_id: user.id,
    method: "GET",
    interval_seconds: 60,
    timeout_ms: 5000,
    expected_status: 200,
    failure_threshold: 3,
    recovery_threshold: 2,
    is_active: true,
    next_check_at: expect.any(String),
    created_at: expect.any(String),
    updated_at: expect.any(String),
    state: {
      monitor_id: monitor.id,
      status: "UNKNOWN",
      consecutive_failures: 0,
      consecutive_successes: 0,
      last_response_time_ms: null,
      last_status_code: null,
      last_processed_at: null,
      last_checked_at: null,
      updated_at: expect.any(String),
    },
  });
  for (const timestamp of [monitor.next_check_at, monitor.created_at, monitor.updated_at, monitor.state.updated_at]) {
    expect(new Date(timestamp).toISOString()).toBe(timestamp);
  }
  const stored = await readMonitorRecord(monitor.id);
  expect(stored).toMatchObject({ user_id: user.id, interval_seconds: 60, is_active: true });
  expect(stored.next_check_at.getTime() - stored.created_at.getTime()).toBe(60_000);
  expect(monitor.next_check_at).toBe(stored.next_check_at.toISOString());
  const { rows: states } = await api.db.query(
    "SELECT monitor_id, status, consecutive_failures, consecutive_successes FROM monitor_states WHERE monitor_id = $1",
    [monitor.id],
  );
  expect(states).toEqual([{
    monitor_id: monitor.id, status: "UNKNOWN", consecutive_failures: 0, consecutive_successes: 0,
  }]);

  await api.db.query(
    `UPDATE monitor_states SET status = 'UP', last_status_code = 200,
       last_processed_at = $2, last_checked_at = $2, updated_at = $2 WHERE monitor_id = $1`,
    [monitor.id, checkedAt],
  );
  await supertest(api.app).get(`${monitorsPath}/${monitor.id}`).set("Authorization", authorization).expect(200, {
    ...monitor,
    state: {
      ...monitor.state,
      status: "UP",
      last_status_code: 200,
      last_processed_at: checkedAt.toISOString(),
      last_checked_at: checkedAt.toISOString(),
      updated_at: checkedAt.toISOString(),
    },
  });
});

test("can create an initially paused monitor with a custom interval", async () => {
  const { authorization } = await signUp();
  const { body: monitor } = await createMonitor(authorization, { is_active: false, interval_seconds: 90 });
  expect(monitor).toMatchObject({ is_active: false, interval_seconds: 90, state: { status: "UNKNOWN" } });
  const stored = await readMonitorRecord(monitor.id);
  expect(stored).toMatchObject({ is_active: false, interval_seconds: 90 });
  expect(stored.next_check_at.getTime() - stored.created_at.getTime()).toBe(90_000);
});

test("lists only owned monitors with current state and deterministic pagination", async () => {
  const { authorization } = await signUp();
  const other = await signUp("other@example.test");
  const { body: first } = await createMonitor(authorization);
  const { body: second } = await createMonitor(authorization, { name: "Health check" });
  const { body: third } = await createMonitor(authorization, { name: "Status page" });
  await createMonitor(other.authorization);
  const newerCreatedAt = new Date("2025-01-02T00:00:00.000Z");
  await api.db.query("UPDATE monitors SET created_at = $2 WHERE id = $1", [first.id, checkedAt]);
  await api.db.query("UPDATE monitors SET created_at = $2 WHERE id = ANY($1::uuid[])", [[second.id, third.id], newerCreatedAt]);
  await recordFailedCheck(first.id);
  const tied = [second, third].sort((a, b) => b.id.localeCompare(a.id))
    .map((monitor) => ({ ...monitor, created_at: newerCreatedAt.toISOString() }));
  const { body: older } = await supertest(api.app).get(`${monitorsPath}/${first.id}`).set("Authorization", authorization)
    .expect(200);
  expect(older.state).toMatchObject({ status: "DOWN", last_status_code: 503 });
  const items = [...tied, older];

  await supertest(api.app).get(monitorsPath).set("Authorization", authorization)
    .expect(200, { items, limit: 20, offset: 0 });
  await supertest(api.app).get(monitorsPath).query({ limit: 2, offset: 1 }).set("Authorization", authorization)
    .expect(200, { items: items.slice(1), limit: 2, offset: 1 });
});

test("applies partial updates and versions only execution changes while resetting live health", async () => {
  const { authorization } = await signUp();
  const { body: monitor } = await createMonitor(authorization);
  const monitorPath = `${monitorsPath}/${monitor.id}`;
  const http = supertest(api.app);
  await recordFailedCheck(monitor.id);
  await api.db.query("UPDATE monitors SET next_check_at = $2 WHERE id = $1", [monitor.id, checkedAt]);
  const original = await readMonitorRecord(monitor.id);
  const originalState = await findMonitorState(api.db, monitor.id);
  const { body: before } = await http.get(monitorPath).set("Authorization", authorization).expect(200);

  const { body: renamed } = await http.patch(monitorPath).set("Authorization", authorization)
    .send({ name: " Updated " }).expect(200);
  expect(renamed).toEqual({ ...before, name: "Updated", updated_at: expect.any(String) });
  const renamedRecord = await readMonitorRecord(monitor.id);
  expect(renamedRecord).toEqual({ ...original, name: "Updated", updated_at: expect.any(Date) });
  expect(await findMonitorState(api.db, monitor.id)).toEqual(originalState);

  const { body: updated } = await http.patch(monitorPath).set("Authorization", authorization)
    .send({ method: "HEAD", interval_seconds: 90 }).expect(200);
  const updatedRecord = await readMonitorRecord(monitor.id);
  expect(updatedRecord).toEqual({
    ...renamedRecord,
    method: "HEAD",
    interval_seconds: 90,
    config_version: renamedRecord.config_version + 1,
    next_check_at: expect.any(Date),
    updated_at: expect.any(Date),
  });
  expect(updatedRecord.next_check_at.getTime() - updatedRecord.updated_at.getTime()).toBe(90_000);
  expect(updated).toEqual({
    ...renamed,
    method: "HEAD",
    interval_seconds: 90,
    next_check_at: updatedRecord.next_check_at.toISOString(),
    updated_at: updatedRecord.updated_at.toISOString(),
    state: { ...monitor.state, updated_at: expect.any(String) },
  });
  expect(await findMonitorState(api.db, monitor.id)).toMatchObject({
    status: "UNKNOWN", consecutive_failures: 0, consecutive_successes: 0,
    last_response_time_ms: null, last_status_code: null, last_processed_at: null, last_checked_at: null,
  });
});

test("rejects invalid configuration and internal fields without changing monitor or state", async () => {
  const { authorization } = await signUp();
  const { body: monitor } = await createMonitor(authorization);
  await recordFailedCheck(monitor.id);
  const original = await readMonitorRecord(monitor.id);
  const state = await findMonitorState(api.db, monitor.id);
  const http = supertest(api.app);
  const monitorPath = `${monitorsPath}/${monitor.id}`;

  for (const invalid of [
    { url: "/relative" }, { method: "POST" }, { interval_seconds: 29 }, { timeout_ms: 15001 }, { expected_status: 600 },
    { failure_threshold: 0 }, { recovery_threshold: 21 }, { name: "Invalid\u0000name" },
  ]) {
    const { body } = await http.patch(monitorPath).set("Authorization", authorization).send(invalid).expect(400);
    expect(body.error).toBe("invalid_request_body");
  }
  for (const field of ["id", "user_id", "config_version", "next_check_at", "deleted_at", "status"]) {
    const rejection = { error: "invalid_request_body", details: [{ field: null, code: "unrecognized_keys" }] };
    await http.post(monitorsPath).set("Authorization", authorization).send({ ...monitorInput, [field]: "unexpected" })
      .expect(400, rejection);
    await http.patch(monitorPath).set("Authorization", authorization).send({ name: "Changed", [field]: "unexpected" })
      .expect(400, rejection);
  }
  expect(await readMonitorRecord(monitor.id)).toEqual(original);
  expect(await findMonitorState(api.db, monitor.id)).toEqual(state);
  expect((await api.db.query("SELECT id FROM monitors")).rows).toEqual([{ id: monitor.id }]);
});

test("pauses and resumes idempotently while preserving or resetting health at the right transition", async () => {
  const { authorization } = await signUp();
  const { body: monitor } = await createMonitor(authorization, { interval_seconds: 45 });
  const monitorPath = `${monitorsPath}/${monitor.id}`;
  const http = supertest(api.app);
  await recordFailedCheck(monitor.id);
  await api.db.query("UPDATE monitors SET next_check_at = $2 WHERE id = $1", [monitor.id, checkedAt]);
  const before = await readMonitorRecord(monitor.id);
  const state = await findMonitorState(api.db, monitor.id);

  const { body: paused } = await http.post(`${monitorPath}/pause`).set("Authorization", authorization).expect(200);
  expect(paused).toMatchObject({ is_active: false, state: { status: "DOWN", consecutive_failures: 3 } });
  const pausedRecord = await readMonitorRecord(monitor.id);
  expect(pausedRecord).toMatchObject({ is_active: false, config_version: before.config_version + 1, next_check_at: checkedAt });
  await http.post(`${monitorPath}/pause`).set("Authorization", authorization).expect(200, paused);
  expect(await readMonitorRecord(monitor.id)).toEqual(pausedRecord);
  expect(await findMonitorState(api.db, monitor.id)).toEqual(state);

  const { body: resumed } = await http.post(`${monitorPath}/resume`).set("Authorization", authorization).send({}).expect(200);
  expect(resumed).toMatchObject({
    is_active: true, state: { status: "UNKNOWN", consecutive_failures: 0, consecutive_successes: 0 },
  });
  const resumedRecord = await readMonitorRecord(monitor.id);
  expect(resumedRecord).toMatchObject({ is_active: true, config_version: pausedRecord.config_version + 1 });
  expect(resumedRecord.next_check_at.getTime() - resumedRecord.updated_at.getTime()).toBe(45_000);
  expect(resumed.next_check_at).toBe(resumedRecord.next_check_at.toISOString());

  await recordFailedCheck(monitor.id);
  const { body: checked } = await http.get(monitorPath).set("Authorization", authorization).expect(200);
  await http.post(`${monitorPath}/resume`).set("Authorization", authorization).expect(200, checked);
  expect(await readMonitorRecord(monitor.id)).toEqual(resumedRecord);
  expect(await findMonitorState(api.db, monitor.id)).toEqual(state);
});

test("soft-deletes with an empty response while retaining monitor and state records", async () => {
  const { authorization } = await signUp();
  const { body: monitor } = await createMonitor(authorization);
  const monitorPath = `${monitorsPath}/${monitor.id}`;
  const http = supertest(api.app);
  await recordFailedCheck(monitor.id);
  const state = await findMonitorState(api.db, monitor.id);

  const deleted = await http.delete(monitorPath).set("Authorization", authorization).expect(204);
  expect(deleted.text).toBe("");
  expect(deleted.headers["content-type"]).toBeUndefined();
  await http.get(monitorPath).set("Authorization", authorization).expect(404, { error: "monitor_not_found" });
  await http.patch(monitorPath).set("Authorization", authorization).send({ name: "Changed" })
    .expect(404, { error: "monitor_not_found" });
  await http.post(`${monitorPath}/resume`).set("Authorization", authorization).expect(404, { error: "monitor_not_found" });
  await http.get(monitorsPath).set("Authorization", authorization).expect(200, { items: [], limit: 20, offset: 0 });
  expect(await readMonitorRecord(monitor.id)).toMatchObject({ is_active: false, deleted_at: expect.any(Date) });
  expect(await findMonitorState(api.db, monitor.id)).toEqual(state);
});

test("returns the same 404 for foreign and missing monitors across member endpoints", async () => {
  const owner = await signUp();
  const other = await signUp("other@example.test");
  const { body: monitor } = await createMonitor(owner.authorization);
  const original = await readMonitorRecord(monitor.id);
  const state = await findMonitorState(api.db, monitor.id);
  for (const id of [monitor.id, randomUUID()]) {
    for (const [method, action] of memberEndpoints) {
      const request = supertest(api.app)[method](`${monitorsPath}/${id}${action}`).set("Authorization", other.authorization);
      if (method === "patch") request.send({ name: "Unauthorized change" });
      await request.expect(404, { error: "monitor_not_found" });
    }
  }
  expect(await readMonitorRecord(monitor.id)).toEqual(original);
  expect(await findMonitorState(api.db, monitor.id)).toEqual(state);
  await supertest(api.app).get(`${monitorsPath}/${monitor.id}`).set("Authorization", owner.authorization).expect(200, monitor);
});

test("returns a generic 500 and rolls back creation when PostgreSQL rejects the state insert", async () => {
  const { authorization } = await signUp();
  await api.db.query("ALTER TABLE monitor_states ADD CONSTRAINT reject_initial_state CHECK (false) NOT VALID");
  try {
    await supertest(api.app).post(monitorsPath).set("Authorization", authorization).send(monitorInput)
      .expect(500, { error: "internal_server_error" });
    expect((await api.db.query("SELECT id FROM monitors")).rows).toEqual([]);
    expect((await api.db.query("SELECT monitor_id FROM monitor_states")).rows).toEqual([]);
  } finally {
    await api.db.query("ALTER TABLE monitor_states DROP CONSTRAINT reject_initial_state");
  }
});

test("keeps health and authentication available alongside the monitor router", async () => {
  const { user, authorization } = await signUp();
  await supertest(api.app).get(`${authPath}/me`).set("Authorization", authorization).expect(200, user);
  const { body } = await supertest(api.app).get("/health").expect(200);
  expect(body).toEqual({ service: "api", status: "ok", timestamp: expect.any(String) });
});
