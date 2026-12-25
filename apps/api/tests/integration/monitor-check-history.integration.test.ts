import { randomUUID } from "node:crypto";
import {
  createMonitorWithState, createUser, insertMonitorCheck, withTransaction, type CreateMonitorCheckInput,
} from "@argus/database";
import supertest from "supertest";
import { expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const { db } = api;
const checksPath = "/api/v1/checks";
const monitorsPath = "/api/v1/monitors";
const from = "2026-01-20T00:00:00.000000Z";
const to = "2026-01-21T00:00:00.000000Z";
const slot = "2026-01-20T12:00:00.100001Z";
const range = { from, to };

async function makeOwner(email = "history-owner@example.test") {
  const user = await createUser(db, { name: "History Owner", email });
  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  return { id: user.id, authorization: "Bearer " + await generateAccessToken(user.id, 1) };
}

function makeMonitor(ownerId: string, name = "History Monitor") {
  return createMonitorWithState(db, ownerId, { name, url: "https://example.test/" });
}

function history(authorization: string, path = checksPath, query: Record<string, string | number> = range) {
  return supertest(api.app).get(path).set("Authorization", authorization).query(query);
}

function monitorHistory(monitorId: string) {
  return monitorsPath + "/" + monitorId + "/checks";
}

async function seedCheck(monitorId: string, scheduledAt = slot, overrides: Partial<CreateMonitorCheckInput> = {}) {
  const started_at = new Date(scheduledAt);
  const { check } = await withTransaction(db, (client) => insertMonitorCheck(client, {
    monitor_id: monitorId,
    outbox_event_id: randomUUID(),
    worker_id: "history-worker-fixture",
    config_version: 1,
    scheduled_at: scheduledAt,
    started_at,
    completed_at: new Date(started_at.getTime() + 20),
    response_time_ms: 20,
    status_code: 200,
    response_size_bytes: 2048,
    is_success: true,
    ...overrides,
  }));
  return check;
}

test.each([checksPath, monitorHistory(randomUUID())])("requires a bearer token for %s", async (path) => {
  await supertest(api.app).get(path).expect(401, { error: "unauthorized" }).expect("WWW-Authenticate", "Bearer");
  await history("Bearer invalid-token", path).expect(401, { error: "unauthorized" });
});

test("lists owned results on both endpoints and selects a specific monitor via the global filter", async () => {
  const owner = await makeOwner();
  const firstMonitor = await makeMonitor(owner.id, "First");
  const secondMonitor = await makeMonitor(owner.id, "Second");
  const first = await seedCheck(firstMonitor.id);
  const second = await seedCheck(secondMonitor.id, "2026-01-20T13:00:00.000000Z");

  const all = await history(owner.authorization).expect(200).expect("Cache-Control", "no-store");
  expect(all.body.items.map(({ id }: { id: string }) => id)).toEqual([second.id, first.id]);
  expect(all.body.next_cursor).toBeNull();
  const member = await history(owner.authorization, monitorHistory(firstMonitor.id)).expect(200);
  expect(member.body).toEqual({
    items: [{
      id: first.id, monitor_id: firstMonitor.id, monitor_name: "First", scheduled_at: slot,
      started_at: "2026-01-20T12:00:00.100000Z", completed_at: "2026-01-20T12:00:00.120000Z",
      response_time_ms: 20, status_code: 200, response_size_bytes: "2048", is_success: true,
      error_type: null, error_message: null,
    }],
    next_cursor: null,
  });
  await history(owner.authorization, checksPath, { ...range, monitor_id: firstMonitor.id }).expect(200, member.body);
});

test("isolates users and returns the same 404 for unowned and nonexistent monitors", async () => {
  const owner = await makeOwner();
  const other = await makeOwner("other-history@example.test");
  const ownedMonitor = await makeMonitor(owner.id);
  const foreignMonitor = await makeMonitor(other.id);
  const owned = await seedCheck(ownedMonitor.id);
  await seedCheck(foreignMonitor.id, "2026-01-20T13:00:00.000000Z");

  const result = await history(owner.authorization).expect(200);
  expect(result.body.items.map(({ id }: { id: string }) => id)).toEqual([owned.id]);
  for (const monitorId of [foreignMonitor.id, randomUUID()]) {
    await history(owner.authorization, monitorHistory(monitorId)).expect(404, { error: "monitor_not_found" });
    await history(owner.authorization, checksPath, { ...range, monitor_id: monitorId })
      .expect(404, { error: "monitor_not_found" });
  }
});

test("an owned monitor returns an empty page for absent or filtered-out history", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const empty = { items: [], next_cursor: null };
  await history(owner.authorization).expect(200, empty);
  await history(owner.authorization, monitorHistory(monitor.id)).expect(200, empty);
  await seedCheck(monitor.id);
  const query = { ...range, is_success: "false" };
  await history(owner.authorization, monitorHistory(monitor.id), query).expect(200, empty);
  await history(owner.authorization, checksPath, { ...query, monitor_id: monitor.id }).expect(200, empty);
});

test("keeps historical results after monitor configuration changes and soft deletion", async () => {
  const owner = await makeOwner();
  const other = await makeOwner("history-non-owner@example.test");
  const monitor = await makeMonitor(owner.id, "Original name");
  const check = await seedCheck(monitor.id);
  const path = monitorsPath + "/" + monitor.id;
  await supertest(api.app).patch(path).set("Authorization", owner.authorization)
    .send({ name: "Updated name", expected_status: 204 }).expect(200);
  await supertest(api.app).delete(path).set("Authorization", owner.authorization).expect(204);

  const member = await history(owner.authorization, monitorHistory(monitor.id)).expect(200);
  expect(member.body.items).toMatchObject([{ id: check.id, monitor_name: "Updated name", status_code: 200 }]);
  await history(owner.authorization, checksPath).expect(200, member.body);
  await history(other.authorization, monitorHistory(monitor.id)).expect(404, { error: "monitor_not_found" });
});

test("filters scheduled timestamps with exact inclusive and exclusive bounds", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  await seedCheck(monitor.id, "2026-01-20T12:00:00.100000Z");
  const first = await seedCheck(monitor.id, "2026-01-20T12:00:00.100001Z");
  const last = await seedCheck(monitor.id, "2026-01-20T12:00:00.100003Z");
  await seedCheck(monitor.id, "2026-01-20T12:00:00.100004Z");

  const response = await history(owner.authorization, monitorHistory(monitor.id), {
    from: "2026-01-20T14:00:00.100001+02:00",
    to: "2026-01-20T12:00:00.100004Z",
  }).expect(200);
  expect(response.body.items.map(({ id }: { id: string }) => id)).toEqual([last.id, first.id]);
});

test("uses the preceding 24 hours by default and supports a caller-supplied end", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const now = Date.now();
  const stamp = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  const recent = await seedCheck(monitor.id, stamp(-1));
  const older = await seedCheck(monitor.id, stamp(-25));
  await seedCheck(monitor.id, stamp(1));
  const current = await history(owner.authorization, checksPath, {}).expect(200);
  expect(current.body.items.map(({ id }: { id: string }) => id)).toEqual([recent.id]);
  const past = await history(owner.authorization, checksPath, { to: stamp(-24) }).expect(200);
  expect(past.body.items.map(({ id }: { id: string }) => id)).toEqual([older.id]);
});

test("filters by success, failure, status code, and monitoring error category", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const ok = await seedCheck(monitor.id);
  const failure = await seedCheck(monitor.id, "2026-01-20T13:00:00.000000Z", {
    is_success: false, status_code: 503, error_type: "UNEXPECTED_STATUS",
  });
  const timeout = await seedCheck(monitor.id, "2026-01-20T14:00:00.000000Z", {
    is_success: false, status_code: null, error_type: "TIMEOUT",
  });
  for (const [filter, ids] of [
    [{ is_success: "true" }, [ok.id]],
    [{ is_success: "false" }, [timeout.id, failure.id]],
    [{ status_code: "503" }, [failure.id]],
    [{ error_type: "TIMEOUT" }, [timeout.id]],
  ] as const) {
    const response = await history(owner.authorization, checksPath, { ...range, ...filter }).expect(200);
    expect(response.body.items.map(({ id }: { id: string }) => id)).toEqual(ids);
  }
});

test("pages equal timestamps by BIGINT ID and preserves sub-millisecond ordering and filtered scope", async () => {
  const owner = await makeOwner();
  const first = await makeMonitor(owner.id, "First");
  const second = await makeMonitor(owner.id, "Second");
  await db.query("ALTER TABLE monitor_checks ALTER COLUMN id RESTART WITH 9007199254740999");
  const smallerId = await seedCheck(first.id, slot, { response_size_bytes: 9_223_372_036_854_775_807n });
  await db.query("ALTER TABLE monitor_checks ALTER COLUMN id RESTART WITH 10000000000000000");
  const largerId = await seedCheck(second.id, slot);
  const earlier = await seedCheck(first.id, "2026-01-20T12:00:00.100000Z");
  await seedCheck(second.id, "2026-01-20T14:00:00.000000Z", { is_success: false, error_type: "TIMEOUT" });

  const firstPage = await history(owner.authorization, checksPath, { ...range, is_success: "true", limit: 1 }).expect(200);
  expect(firstPage.body.items).toMatchObject([{ id: largerId.id, scheduled_at: slot }]);
  expect(firstPage.body.next_cursor).toEqual(expect.any(String));

  const secondPage = await history(owner.authorization, checksPath, { cursor: firstPage.body.next_cursor }).expect(200);
  expect(secondPage.body.items).toMatchObject([{
    id: smallerId.id, scheduled_at: slot, response_size_bytes: "9223372036854775807",
  }]);
  const thirdPage = await history(owner.authorization, checksPath, { cursor: secondPage.body.next_cursor }).expect(200);
  expect(thirdPage.body.items).toMatchObject([{ id: earlier.id, scheduled_at: "2026-01-20T12:00:00.100000Z" }]);
  expect(thirdPage.body.next_cursor).toBeNull();
});

test("defaults to 20 items and carries the monitor and time filters in the cursor", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const secondMonitor = await makeMonitor(owner.id);
  let oldestId = "";
  for (let minute = 0; minute < 21; minute++) {
    const check = await seedCheck(monitor.id, "2026-01-20T12:" + String(minute).padStart(2, "0") + ":00Z");
    if (minute === 0) oldestId = check.id;
  }
  await seedCheck(secondMonitor.id, "2026-01-20T11:00:00Z");
  await seedCheck(monitor.id, "2026-01-19T12:00:00Z");

  const page = await history(owner.authorization, monitorHistory(monitor.id)).expect(200);
  expect(page.body.items).toHaveLength(20);
  const next = await history(owner.authorization, monitorHistory(monitor.id), { cursor: page.body.next_cursor }).expect(200);
  expect(next.body.items).toMatchObject([{ id: oldestId }]);
  expect(next.body.next_cursor).toBeNull();
});

test("rejects malformed and incompatible filters and cursors", async () => {
  const owner = await makeOwner();
  const other = await makeOwner("cursor-other@example.test");
  const monitor = await makeMonitor(owner.id);
  const secondMonitor = await makeMonitor(owner.id);
  const path = monitorHistory(monitor.id);

  const invalid = [
    "limit=0", "limit=101", "limit=1&limit=2", "offset=1", "monitor_id=oops",
    "is_success=TRUE", "status_code=99", "status_code=600", "error_type=unknown",
    "from=2026-01-20", "from=2026-02-30T00%3A00%3A00Z",
    "from=2026-01-20T00%3A00%3A00.0000001Z", "to=2026-01-20T00%3A00%3A00%2B23%3A99",
    "from=2026-01-20T00%3A00%3A00Z&to=2026-01-20T00%3A00%3A00Z",
    "from=2026-01-01T00%3A00%3A00Z&to=2026-02-01T00%3A00%3A00Z", "cursor=invalid",
  ];
  for (const query of invalid) {
    const response = await history(owner.authorization, checksPath + "?" + query, {}).expect(400);
    expect(response.body.error).toBe("invalid_request_query");
  }
  await history(owner.authorization, monitorHistory("invalid"), {}).expect(400);
  await history(owner.authorization, path, { ...range, monitor_id: monitor.id }).expect(400);
  await history(owner.authorization, checksPath, { from: "2026-01-01T00:00:00Z", to: "2026-01-31T00:00:00Z" }).expect(200);

  await seedCheck(monitor.id);
  await seedCheck(monitor.id, "2026-01-20T13:00:00.000000Z");
  const response = await history(owner.authorization, path, { ...range, limit: 1 }).expect(200);
  const cursor: string = response.body.next_cursor;
  const tampered = (cursor.startsWith("a") ? "b" : "a") + cursor.slice(1);
  const invalidCursors: Record<string, string>[] = [{ cursor: tampered }, { cursor, is_success: "false" }, { cursor, from: to }];
  for (const query of invalidCursors) {
    await history(owner.authorization, path, query).expect(400, {
      error: "invalid_request_query", details: [{ field: "cursor", code: "custom" }],
    });
  }
  await history(owner.authorization, monitorHistory(secondMonitor.id), { cursor }).expect(400);
  await history(other.authorization, checksPath, { cursor }).expect(400);
});

test("only returns safe fields and sanitizes legacy diagnostics without rewriting them", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const check = await seedCheck(monitor.id, slot, { is_success: false, error_type: "CONNECTION_ERROR", status_code: null });
  const unsafe = "Authorization: Bearer private-token; password=private-password; response=private-body";
  await db.query(
    "UPDATE monitor_checks SET error_message = $2, started_at = $3, completed_at = $4 WHERE id = $1",
    [check.id, unsafe, "2026-01-20T12:00:00.100002Z", "2026-01-20T12:00:00.100003Z"],
  );

  const response = await history(owner.authorization).expect(200);
  expect(response.body.items).toEqual([{
    id: check.id, monitor_id: monitor.id, monitor_name: monitor.name, scheduled_at: slot,
    started_at: "2026-01-20T12:00:00.100002Z", completed_at: "2026-01-20T12:00:00.100003Z",
    response_time_ms: 20, status_code: null, response_size_bytes: "2048", is_success: false,
    error_type: "CONNECTION_ERROR", error_message: "Connection failed",
  }]);
  expect(response.text).not.toContain(check.outbox_event_id);
  expect(response.text).not.toContain(unsafe);
  const { rows } = await db.query("SELECT error_message FROM monitor_checks WHERE id = $1", [check.id]);
  expect(rows[0].error_message).toBe(unsafe);
});
