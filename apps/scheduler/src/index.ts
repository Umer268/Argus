import { setTimeout as delay } from "node:timers/promises";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { env } from "./config/env.js";
import { runSchedulerTick } from "./scheduler.service.js";

const logger = createLogger("scheduler");
const pool = createDatabasePool(env.DATABASE_URL, {
  application_name: "argus-scheduler",
  max: env.DB_POOL_MAX,
  statement_timeout: 10_000,
  query_timeout: 11_000,
  onError: () => logger.error("Idle PostgreSQL connection failed."),
});
const shutdown = new AbortController();
const { signal } = shutdown;

function requestShutdown(receivedSignal: NodeJS.Signals): void {
  if (signal.aborted) return;
  logger.info("Shutting down scheduler", { signal: receivedSignal });
  shutdown.abort();
  const deadline = setTimeout(() => {
    logger.error("Shutdown deadline exceeded", { errorCategory: "shutdown_timeout" });
    process.exit(1);
  }, 30_000);
  deadline.unref();
}

process.on("SIGINT", requestShutdown);
process.on("SIGTERM", requestShutdown);

logger.info("Scheduler started", {
  pollIntervalMs: env.SCHEDULER_POLL_INTERVAL_MS,
  batchSize: env.SCHEDULER_BATCH_SIZE,
});

try {
  while (!signal.aborted) {
    const startedAt = performance.now();
    try {
      const scheduledEvents = await runSchedulerTick(pool, env.SCHEDULER_BATCH_SIZE);
      const stats = { scheduledEvents, durationMs: Math.round(performance.now() - startedAt) };
      if (scheduledEvents > 0) logger.info("Scheduler tick completed", stats);
      else logger.debug("Scheduler tick completed", stats);
    } catch (error) {
      const errorCode = error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code : undefined;
      logger.error("Scheduler tick failed", { errorCode, durationMs: Math.round(performance.now() - startedAt) });
    }

    if (signal.aborted) break;
    try {
      await delay(env.SCHEDULER_POLL_INTERVAL_MS, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
} finally {
  try {
    await pool.end();
    logger.info("Scheduler stopped");
  } catch {
    logger.error("PostgreSQL pool shutdown failed.");
    process.exitCode = 1;
  }
}
