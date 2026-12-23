import { setTimeout as delay } from "node:timers/promises";
import type { createMonitoringWorker } from "@argus/queue";

type ManagedWorker = Pick<ReturnType<typeof createMonitoringWorker>, "pause" | "close">;

export const workerDrainMs = 30_000;

export async function drainMonitoringWorker(
  worker: ManagedWorker,
  running: Promise<void>,
  interrupted: AbortController,
  graceMs = workerDrainMs,
): Promise<boolean> {
  const deadline = new AbortController();
  const paused = worker.pause(true).then(() => running).then(() => true, () => false);
  let drained: boolean;
  try {
    drained = await Promise.race([paused, delay(graceMs, false, { signal: deadline.signal })]);
  } finally {
    deadline.abort();
  }

  if (drained) {
    await worker.close();
  } else {
    try {
      // Stop renewal and close queue connections first so interrupted jobs remain eligible for stalled recovery.
      await worker.close(true);
    } finally {
      interrupted.abort();
    }
  }
  return drained;
}
