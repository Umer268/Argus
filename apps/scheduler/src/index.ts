import { setTimeout as delay } from "node:timers/promises";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { env } from "./config/env.js";
import { runDailyRetention } from "./retention.schedule.js";
import { createRetentionTask, logRetentionFailure } from "./retention.task.js";
import { runSchedulerCycle } from "./scheduler.service.js";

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
const retention = env.SCHEDULER_RUN_RETENTION ? createRetentionTask() : undefined;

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

const dailyRetention = retention &&
  runDailyRetention((now) => retention.run({ now, signal }), signal, logRetentionFailure);

try {
  while (!signal.aborted) {
    const startedAt = performance.now();
    try {
      const scheduledEvents = await runSchedulerCycle(pool, env.SCHEDULER_BATCH_SIZE, signal);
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
  shutdown.abort();
  try {
    await dailyRetention;
  } finally {
    const connections = await Promise.allSettled([pool.end(), retention?.close()]);
    if (connections.some(({ status }) => status === "rejected")) {
      logger.error("PostgreSQL pool shutdown failed.");
      process.exitCode = 1;
    }
  }
  logger.info("Scheduler stopped");
}
