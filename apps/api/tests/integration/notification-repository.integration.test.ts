import { randomUUID } from "node:crypto";
import {
  createIncident,
  createMonitorWithState,
  createNotification,
  createUser,
  findNotificationById,
  findNotificationByIncidentEvent,
  withTransaction,
  type CreateNotificationInput,
} from "@argus/database";
import { beforeEach, expect, test } from "vitest";
import { createIntegrationContext } from "./setup.js";

const { db } = createIntegrationContext();
let input: CreateNotificationInput;

beforeEach(async () => {
  const owner = await createUser(db, { name: "Monitor Owner", email: "notification-owner@example.test" });
  const monitor = await createMonitorWithState(db, owner.id, { name: "Homepage", url: "https://example.test" });
  const result = await withTransaction(db, (client) => createIncident(client, {
    monitor_id: monitor.id, config_version: monitor.config_version,
    started_at: "2000-02-03T00:00:00Z", failure_reason: "TIMEOUT",
  }));
  if (result.status !== "created") throw new Error("Expected a fixture incident");
  const { incident } = result;
  input = {
    incident_id: incident.id,
    event_type: "OPENED",
    recipient: owner.email,
    template_data: {
      monitorId: monitor.id, startedAt: incident.started_at.toISOString(), detectedAt: incident.detected_at.toISOString(),
      resolvedAt: null, failureReason: "TIMEOUT",
    },
  };
});

function create(overrides: Partial<CreateNotificationInput> = {}) {
  return withTransaction(db, (client) => createNotification(client, { ...input, ...overrides }));
}

test("creates and looks up a notification with database delivery defaults", async () => {
  expect(await findNotificationById(db, randomUUID())).toBeNull();
  expect(await findNotificationByIncidentEvent(db, input.incident_id, "OPENED", "EMAIL")).toBeNull();
  const notification = await create();
  expect(notification).toEqual({
    ...input, id: expect.stringMatching(/^[0-9a-f-]{36}$/), channel: "EMAIL", status: "PENDING", attempts: 0,
    claim_token: null, claim_expires_at: null, first_attempt_at: null, provider_message_id: null, last_error: null,
    prepared_email: null, delivery_uncertain: false, next_attempt_at: null,
    created_at: expect.any(Date), sent_at: null, completed_at: null,
  });
  expect(await findNotificationById(db, notification.id)).toEqual(notification);
  expect(await findNotificationByIncidentEvent(db, input.incident_id, "OPENED", "EMAIL")).toEqual(notification);
  expect(await findNotificationByIncidentEvent(db, input.incident_id, "RESOLVED", "EMAIL")).toBeNull();
});

test("deduplicates concurrent creation and preserves delivery state and snapshots on retry", async () => {
  const [first, second] = await Promise.all([create(), create({ channel: "EMAIL" })]);
  expect(second).toEqual(first);
  await db.query(
    `UPDATE notifications SET attempts = 1, first_attempt_at = NOW(), status = 'SENT',
      sent_at = NOW(), completed_at = NOW(), provider_message_id = 'provider-123' WHERE id = $1`,
    [first.id],
  );
  const sent = await findNotificationById(db, first.id);
  expect(await create({
    recipient: "different@example.test", template_data: { ...input.template_data, failureReason: "DNS_ERROR" },
  })).toEqual(sent);
  expect(sent).toMatchObject({
    recipient: input.recipient, template_data: input.template_data, attempts: 1, status: "SENT", provider_message_id: "provider-123",
  });
  expect((await db.query("SELECT id FROM notifications")).rows).toEqual([{ id: first.id }]);
});

test("enforces the incident foreign key, unique transition identity and cascading delete", async () => {
  await expect(create({ incident_id: randomUUID() })).rejects.toMatchObject({ code: "23503" });
  const opened = await create();
  const resolved = await create({ event_type: "RESOLVED" });
  await expect(db.query(
    `INSERT INTO notifications (incident_id, event_type, recipient, template_data) VALUES ($1, 'OPENED', $2, '{}'::jsonb)`,
    [input.incident_id, input.recipient],
  )).rejects.toMatchObject({ code: "23505", constraint: "notifications_identity" });
  await db.query("DELETE FROM incidents WHERE id = $1", [input.incident_id]);
  expect(await findNotificationById(db, opened.id)).toBeNull();
  expect(await findNotificationById(db, resolved.id)).toBeNull();
});

test("enforces value, lease, and completion constraints", async () => {
  const { id } = await create();
  const invalidUpdates = [
    ["event_type = 'OTHER'", "notifications_event_type_valid"],
    ["channel = 'SMS'", "notifications_channel_valid"],
    ["status = 'OTHER', completed_at = NOW()", "notifications_status_valid"],
    ["attempts = -1", "notifications_attempts_nonnegative"],
    ["template_data = '[]'::jsonb", "notifications_template_object"],
    ["template_data = 'null'::jsonb", "notifications_template_object"],
    ["claim_token = gen_random_uuid()", "notifications_claim_pair"],
    ["claim_expires_at = NOW()", "notifications_claim_pair"],
    ["status = 'SENT', completed_at = NOW(), provider_message_id = 'provider-123'", "notifications_sent_metadata"],
    ["status = 'SENT', completed_at = NOW(), sent_at = NOW()", "notifications_sent_metadata"],
    ["completed_at = NOW()", "notifications_completion_valid"],
    ["status = 'FAILED'", "notifications_completion_valid"],
  ];
  for (const [assignment, constraint] of invalidUpdates) {
    await expect(db.query(`UPDATE notifications SET ${assignment} WHERE id = $1`, [id]), assignment)
      .rejects.toMatchObject({ code: "23514", constraint });
  }

  await db.query("UPDATE notifications SET claim_token = gen_random_uuid(), claim_expires_at = NOW() WHERE id = $1", [id]);
  await expect(db.query("UPDATE notifications SET status = 'UNKNOWN', completed_at = NOW() WHERE id = $1", [id]))
    .rejects.toMatchObject({ code: "23514", constraint: "notifications_terminal_claim" });
  for (const status of ["FAILED", "SUPPRESSED", "UNKNOWN"]) {
    await db.query(
      `UPDATE notifications SET status = $2, completed_at = NOW(), claim_token = NULL, claim_expires_at = NULL WHERE id = $1`,
      [id, status],
    );
    expect(await findNotificationById(db, id)).toMatchObject({ status, completed_at: expect.any(Date) });
  }
});

test("prepared email can contain only the payload fields for the original notification and recipient", async () => {
  const notification = await create();
  const prepared = {
    sender: "alerts@example.test", recipient: notification.recipient, subject: "Incident opened",
    html: "<p>Incident opened</p>", text: "Incident opened", idempotencyKey: `argus-notification/${notification.id}`,
  };
  const write = (value: unknown) => db.query("UPDATE notifications SET prepared_email = $2::jsonb WHERE id = $1",
    [notification.id, JSON.stringify(value)]);
  for (const value of [42, { ...prepared, recipient: "different@example.test" },
    { ...prepared, idempotencyKey: `argus-notification/${randomUUID()}` }, { ...prepared, apiKey: "test-secret" }]) {
    await expect(write(value)).rejects.toMatchObject({ code: "23514", constraint: "notifications_prepared_email_valid" });
  }
  await write(prepared);
  expect(await findNotificationById(db, notification.id)).toMatchObject({ prepared_email: prepared });
});
