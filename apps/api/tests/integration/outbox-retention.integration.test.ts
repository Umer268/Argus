import { randomUUID } from "node:crypto";
import { createMonitorWithState, createUser, isMonitorCheckArchived } from "@argus/database";
import { expect, test } from "vitest";
import { runRetention } from "../../../scheduler/src/retention.service.js";
import { createIntegrationContext } from "./setup.js";

const { db } = createIntegrationContext();
const now = new Date("2026-06-01T00:00:00.000Z");
const options = { now, rawDays: 30, aggregateDays: 90, outboxDays: 30, batchSize: 2, maxBatches: 1 };

async function addEvent(type: string, key: string, payload: object, publication: string | null, failed: string | null = null) {
  const { rows: [{ id }] } = await db.query<{ id: string }>(
    `INSERT INTO outbox_events (event_type, deduplication_key, payload, published_at, failed_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`, [type, key, JSON.stringify(payload), publication, failed],
  );
  return id;
}

test("purges only aged confirmed events with an archived or durably terminal outcome", async () => {
  const owner = await createUser(db, { name: "Retention", email: "outbox-retention@example.test" });
  const monitor = await createMonitorWithState(db, owner.id, { name: "Fixture", url: "https://example.test/" });
  const { rows: [{ id: incidentId }] } = await db.query<{ id: string }>(
    `INSERT INTO incidents (monitor_id, config_version, started_at, detected_at, failure_reason)
     VALUES ($1, 1, '2026-03-01', '2026-03-01', 'TIMEOUT') RETURNING id`, [monitor.id],
  );
  const old = "2026-04-01T00:00:00Z";
  const recent = "2026-05-20T00:00:00Z";
  const scheduled = (slot: string, published: string | null, failed: string | null = null) => addEvent(
    "CHECK_SCHEDULED", randomUUID(), { monitorId: monitor.id, scheduledAt: slot, configVersion: 1 }, published, failed,
  );
  const archivedSlot = "2026-04-02T10:00:00Z";
  const archived = await scheduled(archivedSlot, old);
  const delayedPublication = await scheduled(archivedSlot, recent);
  const openSlot = await scheduled(recent, old);
  const invalidSlot = await scheduled("2026-04-99T00:00:00Z", old);
  const nonCanonicalSlot = await scheduled("-infinity", old);
  const pending = await scheduled(archivedSlot, null);
  const failed = await scheduled(archivedSlot, null, old);
  const { rows: notices } = await db.query<{ id: string; event_type: string }>(
    `INSERT INTO notifications (incident_id, event_type, recipient, template_data, status, completed_at)
     VALUES ($1, 'OPENED', $2, '{}', 'SUPPRESSED', $3), ($1, 'RESOLVED', $2, '{}', 'UNKNOWN', $3)
     RETURNING id, event_type`, [incidentId, owner.email, old],
  );
  const [suppressed, uncertain] = await Promise.all(notices.map((notice) => addEvent(
    "INCIDENT_" + notice.event_type, notice.id, { notificationId: notice.id, incidentId }, old,
  )));
  const mismatch = await addEvent("INCIDENT_RESOLVED", notices[0].id, {
    notificationId: notices[0].id, incidentId,
  }, old);

  expect(await runRetention(db, { ...options, dryRun: true })).toMatchObject({
    publishedOutboxCandidates: 2, publishedOutboxCandidatesTruncated: false, publishedOutboxDeleted: 0,
  });
  expect(await isMonitorCheckArchived(db, archivedSlot)).toBe(false);
  expect(await runRetention(db, options)).toMatchObject({ outboxBatches: 1, publishedOutboxDeleted: 2 });
  const { rows } = await db.query<{ id: string }>("SELECT id FROM outbox_events ORDER BY id");
  expect(rows.map(({ id }) => id)).toEqual([delayedPublication, openSlot, invalidSlot, nonCanonicalSlot, pending, failed, uncertain, mismatch].sort());
  expect(rows.map(({ id }) => id)).not.toContain(archived);
  expect(rows.map(({ id }) => id)).not.toContain(suppressed);
  expect(await isMonitorCheckArchived(db, archivedSlot)).toBe(true);
  expect(await runRetention(db, options)).toMatchObject({ publishedOutboxDeleted: 0 });
  expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(2);
});
