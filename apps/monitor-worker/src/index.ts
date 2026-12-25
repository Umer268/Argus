import { randomUUID } from "node:crypto";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { createMonitoringWorker, createWorkerRedisConnection, outboxJobIdSchema } from "@argus/queue";
import { env } from "./config/env.js";
import { createMonitorProcessor } from "./monitor.processor.js";
import { drainMonitoringWorker, workerDrainMs } from "./worker.lifecycle.js";

const workerId = `monitor-worker:${randomUUID()}`;
const logger = createLogger("monitor-worker");
logger.defaultMeta = { ...logger.defaultMeta, workerId };
const db = createDatabasePool(env.DATABASE_URL, {
  application_name: workerId,
  max: env.DB_POOL_MAX,
  statement_timeout: 5_000,
  query_timeout: 6_000,
  onError: () => logger.error("Idle PostgreSQL connection failed."),
});
const connection = createWorkerRedisConnection(env.REDIS_URL, () => logger.warn("Monitoring Redis connection failed."));
const interrupted = new AbortController();
const processor = createMonitorProcessor({ db, workerId, logger, shutdownSignal: interrupted.signal });
const worker = createMonitoringWorker(connection, processor, {
  name: workerId,
  concurrency: env.MONITOR_WORKER_CONCURRENCY,
  lockDuration: env.MONITOR_WORKER_LOCK_DURATION_MS,
  stalledInterval: env.MONITOR_WORKER_STALLED_INTERVAL_MS,
});

worker.on("error", () => logger.error("Monitoring worker error."));
worker.on("completed", (job, result) => logger.info("Monitoring job completed", {
  jobId: outboxJobIdSchema.safeParse(job.id).data, status: result.status,
  durationMs: job.finishedOn && job.processedOn ? Math.max(0, job.finishedOn - job.processedOn) : undefined,
}));
worker.on("failed", (job) => logger.warn("Monitoring job failed", {
  jobId: outboxJobIdSchema.safeParse(job?.id).data, attemptsMade: job?.attemptsMade,
}));
worker.on("stalled", (jobId) => logger.warn("Monitoring job stalled", { jobId: outboxJobIdSchema.safeParse(jobId).data }));
worker.once("ready", () => logger.info("Monitoring worker ready"));
logger.info("Monitoring worker started", { concurrency: worker.concurrency });

const running = worker.run();
let shuttingDown = false;
async function shutdown(signal?: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("Shutting down monitoring worker", { signal });
  const hardDeadline = setTimeout(() => {
    logger.error("Monitoring worker shutdown deadline exceeded");
    process.exit(1);
  }, workerDrainMs + 10_000);

  try {
    if (!await drainMonitoringWorker(worker, running, interrupted)) {
      logger.warn("Monitoring worker stopped with jobs eligible for recovery");
    }
  } catch {
    logger.error("Monitoring worker could not close cleanly");
    process.exitCode = 1;
  } finally {
    interrupted.abort();
    try {
      const cleanup = await Promise.allSettled([Promise.resolve().then(() => connection.disconnect()), db.end()]);
      if (cleanup.some(({ status }) => status === "rejected")) {
        logger.error("Monitoring worker could not close its database or Redis connection");
        process.exitCode = 1;
      }
    } finally {
      clearTimeout(hardDeadline);
    }
  }
  logger.info("Monitoring worker stopped");
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
void running.catch(() => {
  logger.error("Monitoring worker polling failed");
  process.exitCode = 1;
  void shutdown();
});
