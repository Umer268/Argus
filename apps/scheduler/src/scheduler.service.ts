import { findDueMonitorsForUpdate, persistScheduledBatch, withTransaction } from "@argus/database";

type DatabasePool = Parameters<typeof withTransaction>[0];
const maxBatchesPerCycle = 4;

export async function runSchedulerTick(pool: DatabasePool, batchSize: number): Promise<number> {
  return withTransaction(pool, async (client) => {
    const monitors = await findDueMonitorsForUpdate(client, batchSize);
    await persistScheduledBatch(client, monitors);
    return monitors.length;
  });
}

/** Drain a limited number of saturated batches before the caller waits for the next poll. */
export async function runSchedulerCycle(pool: DatabasePool, batchSize: number, signal?: AbortSignal): Promise<number> {
  let scheduled = 0;
  for (let batch = 0; batch < maxBatchesPerCycle && !signal?.aborted; batch++) {
    const count = await runSchedulerTick(pool, batchSize);
    scheduled += count;
    if (count < batchSize) break;
  }
  return scheduled;
}
