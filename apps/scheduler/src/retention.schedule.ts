import { setTimeout as delay } from "node:timers/promises";

export async function runDailyRetention(
  run: (now: Date) => Promise<unknown>,
  signal: AbortSignal,
  onError: (error: unknown) => void,
): Promise<void> {
  while (!signal.aborted) {
    const now = new Date();
    const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    try {
      await run(now);
    } catch (error) {
      onError(error);
    }

    if (signal.aborted) break;
    try {
      await delay(Math.max(0, nextMidnight - Date.now()), undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
