import { findDueMonitorsForUpdate, insertOutboxEvent, updateNextCheckAt, withTransaction } from "@argus/database";

type DatabasePool = Parameters<typeof withTransaction>[0];

export async function runSchedulerTick(pool: DatabasePool, batchSize: number): Promise<number> {
  return withTransaction(pool, async (client) => {
    const monitors = await findDueMonitorsForUpdate(client, batchSize);
    for (const monitor of monitors) {
      // Match the API's millisecond ISO format while preserving finer PostgreSQL timestamps when present.
      const scheduledAt = monitor.scheduled_at.replace(/000Z$/, "Z");
      await insertOutboxEvent(client, {
        event_type: "CHECK_SCHEDULED",
        deduplication_key: `${monitor.id}:${scheduledAt}`,
        payload: { monitorId: monitor.id, scheduledAt, configVersion: monitor.config_version },
      });
      await updateNextCheckAt(client, monitor.id, monitor.following_check_at);
    }
    return monitors.length;
  });
}
