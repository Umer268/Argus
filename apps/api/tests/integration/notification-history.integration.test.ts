import { randomUUID } from "node:crypto";
import { createMonitorWithState, createUser, notificationStatuses, softDeleteMonitor,
  type NotificationEventType, type NotificationHistoryItem, type NotificationStatus } from "@argus/database";
import { createClient } from "redis";
import supertest from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext();
const { db } = api;
const path = "/api/v1/notifications";
const now = new Date("2026-03-09T08:17:42.125Z");
const minute = 60_000;
const olderRange = { from: "2026-02-01T00:00:00Z", to: "2026-02-02T00:00:00Z" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});

afterEach(() => vi.useRealTimers());

async function makeOwner(email = "notification-owner@example.test") {
  const user = await createUser(db, { name: "Notification Owner", email });
  const { generateAccessToken } = await import("../../src/modules/auth/auth.token.js");
  return { id: user.id, email: user.email, authorization: "Bearer " + await generateAccessToken(user.id, 1) };
}

function makeMonitor(userId: string, name = "Homepage", url = "https://example.test/") {
  return createMonitorWithState(db, userId, { name, url });
}

async function seedIncident(monitorId: string) {
  const { rows: [{ id }] } = await db.query<{ id: string }>(
    `INSERT INTO incidents (monitor_id, config_version, started_at, detected_at, resolved_at, resolution_reason, failure_reason)
     VALUES ($1, 1, $2, $2, $2, 'RECOVERED', 'TIMEOUT') RETURNING id`,
    [monitorId, olderRange.from],
  );
  return id;
}

function minutesAgo(minutes: number): Date {
  return new Date(now.getTime() - minutes * minute);
}

function preciseIso(date: Date): string {
  return date.toISOString().slice(0, -1) + "000Z";
}

async function seedNotification(
  incidentId: string,
  recipient: string,
  {
    id = randomUUID(),
    status = "PENDING",
    eventType = "OPENED",
    createdAt = minutesAgo(5),
    failure = null,
  }: { id?: string; status?: NotificationStatus; eventType?: NotificationEventType; createdAt?: Date | string; failure?: string | null } = {},
) {
  await db.query(
    `INSERT INTO notifications (
       id, incident_id, event_type, recipient, status, created_at, completed_at, sent_at, template_data,
       provider_message_id, last_error, attempts, delivery_uncertain
     ) VALUES (
       $1, $2, $3, $4, $5::text, $6::timestamptz,
       CASE WHEN $5 <> 'PENDING' THEN $6::timestamptz + INTERVAL '1 second' END,
       CASE WHEN $5 = 'SENT' THEN $6::timestamptz + INTERVAL '1 second' END,
       '{"message":"private-template-data"}'::jsonb,
       CASE WHEN $5 = 'SENT' THEN 'private-provider-message-id' END, $7,
       CASE WHEN $5 IN ('SENT', 'FAILED', 'UNKNOWN') THEN 1 ELSE 0 END, $5 = 'UNKNOWN'
     )`,
    [id, incidentId, eventType, recipient, status, createdAt, failure],
  );
  return id;
}

function notifications(authorization?: string, suffix = "", app = api.app) {
  const request = supertest(app).get(path + suffix);
  return authorization ? request.set("Authorization", authorization) : request;
}

function listedIds(items: NotificationHistoryItem[]) {
  return items.map(({ id }) => id);
}

test.each(["", "/" + randomUUID()])("requires valid authentication for notification history%s", async (suffix) => {
  await notifications(undefined, suffix).expect(401, { error: "unauthorized" }).expect("WWW-Authenticate", "Bearer");
  await notifications("Bearer invalid-token", suffix).expect(401, { error: "unauthorized" });
});

test("lists recent notifications with safe metadata and omits unavailable sent timestamps", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const incident = await seedIncident(monitor.id);
  const sent = await seedNotification(incident, owner.email, { status: "SENT", createdAt: minutesAgo(2) });
  const pending = await seedNotification(incident, owner.email, { eventType: "RESOLVED" });
  await seedNotification(await seedIncident(monitor.id), owner.email, { createdAt: minutesAgo(24 * 60 + 1) });

  const { body } = await notifications(owner.authorization).expect(200).expect("Cache-Control", "no-store");
  expect(body).toEqual({
    items: [
      {
        id: sent, incident_id: incident, monitor_id: monitor.id, monitor_name: monitor.name,
        event_type: "OPENED", channel: "EMAIL", status: "SENT", recipient: owner.email, attempts: 1,
        created_at: preciseIso(minutesAgo(2)), sent_at: preciseIso(new Date(minutesAgo(2).getTime() + 1_000)),
        completed_at: preciseIso(new Date(minutesAgo(2).getTime() + 1_000)),
      },
      {
        id: pending, incident_id: incident, monitor_id: monitor.id, monitor_name: monitor.name,
        event_type: "RESOLVED", channel: "EMAIL", status: "PENDING", recipient: owner.email, attempts: 0,
        created_at: preciseIso(minutesAgo(5)), completed_at: null,
      },
    ],
    next_cursor: null,
  });
});

test("fetches details outside the list window with safe delivery uncertainty and failure metadata", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const incident = await seedIncident(monitor.id);
  const id = await seedNotification(incident, owner.email, {
    status: "UNKNOWN", failure: "request_timeout", createdAt: olderRange.from,
  });

  await notifications(owner.authorization, "/" + id.toUpperCase()).expect(200, {
    id, incident_id: incident, monitor_id: monitor.id, monitor_name: monitor.name,
    event_type: "OPENED", channel: "EMAIL", status: "UNKNOWN", recipient: owner.email, attempts: 1,
    created_at: "2026-02-01T00:00:00.000000Z", completed_at: "2026-02-01T00:00:01.000000Z",
    failure_reason: "request_timeout", delivery_uncertain: true,
  });
});

test("isolates notifications by incident monitor ownership even when recipient addresses match another user", async () => {
  const owner = await makeOwner();
  const other = await makeOwner("other-notification@example.test");
  const monitor = await makeMonitor(owner.id);
  const foreign = await makeMonitor(other.id);
  const ownIncident = await seedIncident(monitor.id);
  const foreignIncident = await seedIncident(foreign.id);
  const ownedNotice = await seedNotification(ownIncident, other.email);
  const foreignNotice = await seedNotification(foreignIncident, owner.email);

  const response = await notifications(owner.authorization).expect(200);
  expect(response.body.items).toMatchObject([{ id: ownedNotice, recipient: other.email }]);
  await notifications(owner.authorization, "/" + ownedNotice).expect(200);
  for (const id of [foreignNotice, randomUUID()]) {
    await notifications(owner.authorization, "/" + id).expect(404, { error: "notification_not_found" });
  }
  await notifications(other.authorization, "/" + ownedNotice).expect(404, { error: "notification_not_found" });
  for (const query of [{ monitor_id: foreign.id }, { incident_id: foreignIncident }]) {
    await notifications(owner.authorization).query(query).expect(200, { items: [], next_cursor: null });
  }
});

test("returns an empty page for a user with no matching history", async () => {
  const owner = await makeOwner();
  await notifications(owner.authorization).expect(200, { items: [], next_cursor: null });
  await notifications(owner.authorization).query({ monitor_id: randomUUID() })
    .expect(200, { items: [], next_cursor: null });
});

test("filters all five statuses and supports incident, monitor, event type, and channel filters", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const second = await makeMonitor(owner.id, "Second");
  const incident = await seedIncident(monitor.id);
  const ids = new Map<NotificationStatus, string>();
  for (const status of notificationStatuses) {
    const monitorIncident = status === "SENT" ? incident : await seedIncident(second.id);
    ids.set(status, await seedNotification(monitorIncident, owner.email, { status }));
  }
  const recovery = await seedNotification(incident, owner.email, { status: "SENT", eventType: "RESOLVED" });

  for (const [status, id] of ids) {
    const { body } = await notifications(owner.authorization).query({ status, event_type: "OPENED" }).expect(200);
    expect(body.items).toMatchObject([{ id, status }]);
    expect(body.next_cursor).toBeNull();
  }
  const monitorPage = await notifications(owner.authorization).query({ monitor_id: monitor.id.toUpperCase() }).expect(200);
  expect(listedIds(monitorPage.body.items)).toEqual(expect.arrayContaining([ids.get("SENT"), recovery]));
  expect(monitorPage.body.items).toHaveLength(2);
  const incidentPage = await notifications(owner.authorization).query({
    incident_id: incident, event_type: "RESOLVED", channel: "EMAIL",
  }).expect(200);
  expect(incidentPage.body.items).toMatchObject([{ id: recovery, incident_id: incident, event_type: "RESOLVED", channel: "EMAIL" }]);
});

test("uses inclusive and exclusive creation timestamps with timezone and microsecond precision", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const insert = async (createdAt: string) => seedNotification(await seedIncident(monitor.id), owner.email, { createdAt });
  await insert("2026-02-01T00:00:00.000000Z");
  const first = await insert("2026-02-01T00:00:00.000001Z");
  const last = await insert("2026-02-01T00:00:00.000003Z");
  await insert("2026-02-01T00:00:00.000004Z");

  const { body } = await notifications(owner.authorization)
    .query({ from: "2026-02-01T02:00:00.000001+02:00", to: "2026-02-01T00:00:00.000004Z" }).expect(200);
  expect(listedIds(body.items)).toEqual([last, first]);
  expect(body.items[1].created_at).toBe("2026-02-01T00:00:00.000001Z");
});

test("paginates tied timestamps by UUID and preserves the original filters and window", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const other = await makeMonitor(owner.id, "Another monitor");
  const timestamp = "2026-02-01T12:00:00.000001Z";
  const high = "f0000000-0000-4000-8000-000000000001";
  const low = "10000000-0000-4000-8000-000000000001";
  await seedNotification(await seedIncident(monitor.id), owner.email, { status: "FAILED", createdAt: timestamp, id: low });
  await seedNotification(await seedIncident(monitor.id), owner.email, { status: "FAILED", createdAt: timestamp, id: high });
  const earlier = await seedNotification(await seedIncident(monitor.id), owner.email, {
    status: "FAILED", createdAt: "2026-02-01T12:00:00.000000Z",
  });
  await seedNotification(await seedIncident(monitor.id), owner.email, { status: "SENT", createdAt: timestamp });
  await seedNotification(await seedIncident(other.id), owner.email, { status: "FAILED", createdAt: timestamp });

  const first = await notifications(owner.authorization)
    .query({ ...olderRange, status: "FAILED", monitor_id: monitor.id, limit: 1 }).expect(200);
  expect(listedIds(first.body.items)).toEqual([high]);
  expect(first.body.next_cursor).toEqual(expect.any(String));
  const second = await notifications(owner.authorization).query({ cursor: first.body.next_cursor }).expect(200);
  expect(listedIds(second.body.items)).toEqual([low]);
  const third = await notifications(owner.authorization).query({ cursor: second.body.next_cursor }).expect(200);
  expect(listedIds(third.body.items)).toEqual([earlier]);
  expect(third.body.next_cursor).toBeNull();
});

test("keeps the default time window fixed when a cursor is used later", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  const older = await seedNotification(await seedIncident(monitor.id), owner.email, { createdAt: minutesAgo(24 * 60 - 1) });
  await seedNotification(await seedIncident(monitor.id), owner.email, { createdAt: minutesAgo(10) });
  const first = await notifications(owner.authorization).query({ limit: 1 }).expect(200);

  vi.setSystemTime(new Date(now.getTime() + 2 * minute));
  const second = await notifications(owner.authorization).query({ cursor: first.body.next_cursor }).expect(200);
  expect(listedIds(second.body.items)).toEqual([older]);
  expect(second.body.next_cursor).toBeNull();
});

test("defaults to 20 results and permits a page size of 100", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id);
  for (let index = 0; index < 21; index++) {
    await seedNotification(await seedIncident(monitor.id), owner.email, { createdAt: minutesAgo(index + 1) });
  }
  const first = await notifications(owner.authorization).expect(200);
  expect(first.body.items).toHaveLength(20);
  expect(first.body.next_cursor).toEqual(expect.any(String));
  const large = await notifications(owner.authorization).query({ limit: 100 }).expect(200);
  expect(large.body.items).toHaveLength(21);
  expect(large.body.next_cursor).toBeNull();
});

test("rejects malformed filters, timestamps, ranges, and UUIDs", async () => {
  const owner = await makeOwner();
  const invalid = [
    "monitor_id=oops", "incident_id=oops", "status=DELIVERED", "event_type=RECOVERED", "channel=SMS",
    "status=SENT&status=FAILED", "limit=0", "limit=101", "offset=1", "cursor=not-a-cursor",
    "from=2026-02-01", "to=2026-02-30T00%3A00%3A00Z", "to=2026-02-01T00%3A00%3A00.0000001Z",
    "from=2026-02-01T00%3A00%3A00Z&to=2026-02-01T00%3A00%3A00Z",
    "from=2026-01-01T00%3A00%3A00Z&to=2026-02-01T00%3A00%3A00Z",
  ];
  for (const query of invalid) {
    const { body } = await notifications(owner.authorization, "?" + query).expect(400);
    expect(body.error).toBe("invalid_request_query");
  }
  await notifications(owner.authorization, "/not-a-uuid")
    .expect(400, { error: "invalid_request_params", details: [{ field: "notificationId", code: "invalid_format" }] });
  await notifications(owner.authorization, "/%ZZ").expect(400, { error: "invalid_request_params" });
  await notifications(owner.authorization).query({ from: "2026-01-01T00:00:00Z", to: "2026-01-31T00:00:00Z" }).expect(200);
});

test("rejects altered, conflicting, foreign-owner, and cross-resource cursors", async () => {
  const owner = await makeOwner();
  const other = await makeOwner("cursor-owner@example.test");
  const monitor = await makeMonitor(owner.id);
  const incident = await seedIncident(monitor.id);
  await seedNotification(incident, owner.email, { status: "FAILED" });
  await seedNotification(incident, owner.email, { status: "FAILED", eventType: "RESOLVED" });
  const first = await notifications(owner.authorization).query({ limit: 1, status: "FAILED" }).expect(200);
  const cursor: string = first.body.next_cursor;
  const altered = (cursor.startsWith("a") ? "b" : "a") + cursor.slice(1);

  await notifications(owner.authorization).query({ cursor: altered }).expect(400);
  await notifications(owner.authorization).query({ cursor, status: "SENT" }).expect(400, {
    error: "invalid_request_query", details: [{ field: "cursor", code: "custom" }],
  });
  await notifications(owner.authorization).query({ cursor, from: olderRange.from }).expect(400);
  await notifications(other.authorization).query({ cursor }).expect(400);
  await supertest(api.app).get("/api/v1/checks").set("Authorization", owner.authorization).query({ cursor }).expect(400);
});

test("preserves list and detail access after the associated monitor is soft deleted", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id, "Deleted monitor");
  const id = await seedNotification(await seedIncident(monitor.id), owner.email);
  await softDeleteMonitor(db, owner.id, monitor.id);

  const { body } = await notifications(owner.authorization).query({ monitor_id: monitor.id }).expect(200);
  expect(body.items).toMatchObject([{ id, monitor_id: monitor.id, monitor_name: monitor.name }]);
  await notifications(owner.authorization, "/" + id).expect(200);
});

test("excludes internal fields and leaves notifications and outbox unchanged with Redis disconnected", async () => {
  const owner = await makeOwner();
  const monitor = await makeMonitor(owner.id, "Safe label", "https://example.test/?token=private-monitor-config");
  const incident = await seedIncident(monitor.id);
  const id = await seedNotification(incident, owner.email, { failure: "private_provider_diagnostic" });
  const claim = randomUUID();
  await db.query(
    `UPDATE notifications SET first_attempt_at = $2, attempts = 2, claim_token = $3, claim_expires_at = $4,
       prepared_email = $5, provider_message_id = 'private-fields-provider-id', delivery_uncertain = true WHERE id = $1`,
    [id, minutesAgo(3), claim, minutesAgo(-3), JSON.stringify({
      sender: "sender@example.test", recipient: owner.email, subject: "private-email-subject",
      html: "<p>private-email-html</p>", text: "private-email-text", idempotencyKey: "argus-notification/" + id,
    })],
  );
  const snapshot = () => db.query("SELECT to_jsonb(n) AS row FROM notifications AS n WHERE id = $1", [id]);
  const before = await snapshot();
  const disconnected = createClient({ url: api.redisUrl, disableOfflineQueue: true });
  const { createApp } = await import("../../src/app.js");
  const app = createApp(db, api.logger, disconnected);
  const item = {
    id, incident_id: incident, monitor_id: monitor.id, monitor_name: monitor.name,
    event_type: "OPENED", channel: "EMAIL", status: "PENDING", recipient: owner.email,
    attempts: 2, created_at: preciseIso(minutesAgo(5)), completed_at: null, failure_reason: "delivery_failed",
  };

  await notifications(owner.authorization, "", app).expect(200, { items: [item], next_cursor: null });
  await notifications(owner.authorization, "/" + id, app).expect(200, { ...item, delivery_uncertain: true });
  expect((await snapshot()).rows).toEqual(before.rows);
  expect((await db.query("SELECT id FROM outbox_events")).rowCount).toBe(0);
  expect(disconnected.isOpen).toBe(false);
});

test("creates the notification creation-time and ID index used by history pagination", async () => {
  const { rows } = await db.query<{ indexdef: string }>(
    "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notifications_history_idx'",
  );
  expect(rows).toEqual([{ indexdef: expect.stringMatching(/USING btree \(created_at DESC, id DESC\)$/) }]);
});
