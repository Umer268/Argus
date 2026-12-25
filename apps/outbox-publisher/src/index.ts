import { setTimeout as delay } from "node:timers/promises";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import {
  checkProducerRedisReady,
  connectProducerRedis,
  createMonitoringQueue,
  createNotificationQueue,
  createProducerRedisConnection,
  createQueueConnection,
} from "@argus/queue";
import { env } from "./config/env.js";
import { calculateRetryDelay } from "./publisher.retry.js";
import { routeOutboxEvent } from "./publisher.router.js";
import { runPublisherIteration, type PublisherOptions } from "./publisher.service.js";

const logger = createLogger("outbox-publisher");
const pool = createDatabasePool(env.DATABASE_URL, {
  application_name: "argus-outbox-publisher",
  max: env.DB_POOL_MAX,
  statement_timeout: 10_000,
  query_timeout: 11_000,
  onError: () => logger.error("Idle PostgreSQL connection failed."),
});
const redis = createProducerRedisConnection(env.REDIS_URL);
redis.on("error", () => logger.warn("Outbox producer Redis connection failed."));

const shutdown = new AbortController();
const { signal } = shutdown;
const options: PublisherOptions = {
  batchSize: env.OUTBOX_BATCH_SIZE,
  leaseDurationMs: env.OUTBOX_LEASE_DURATION_MS,
  maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
  retryBaseMs: env.OUTBOX_RETRY_BASE_MS,
  retryMaxMs: env.OUTBOX_RETRY_MAX_MS,
};

let connection: ReturnType<typeof createQueueConnection> | undefined;
let queues: {
  monitoring: ReturnType<typeof createMonitoringQueue>;
  notification: ReturnType<typeof createNotificationQueue>;
} | undefined;

async function getQueues() {
  if (queues) return queues;
  connection ??= createQueueConnection(redis);
  const opened = { monitoring: createMonitoringQueue(connection), notification: createNotificationQueue(connection) };
  for (const queue of Object.values(opened)) {
    queue.on("error", () => logger.warn("Outbox queue operation failed", { queue: queue.name }));
  }
  const readiness = await Promise.allSettled(Object.values(opened).map((queue) => queue.waitUntilReady()));
  if (readiness.some(({ status }) => status === "rejected")) {
    await Promise.allSettled(Object.values(opened).map((queue) => queue.close()));
    throw new Error("Outbox queues could not initialize");
  }
  queues = opened;
  return queues;
}

function requestShutdown(receivedSignal: NodeJS.Signals) {
  if (signal.aborted) return;
  logger.info("Shutting down outbox publisher", { signal: receivedSignal });
  shutdown.abort();
  const deadline = setTimeout(() => {
    logger.error("Shutdown deadline exceeded", { errorCategory: "shutdown_timeout" });
    process.exit(1);
  }, 30_000);
  deadline.unref();
}

process.on("SIGINT", requestShutdown);
process.on("SIGTERM", requestShutdown);
logger.info("Outbox publisher started", { pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS, batchSize: options.batchSize });

let failures = 0;
try {
  while (!signal.aborted) {
    let claimed = 0;
    try {
      await connectProducerRedis(redis);
      if (signal.aborted) break;
      const activeQueues = await getQueues();
      const result = await runPublisherIteration(pool, {
        checkReady: () => checkProducerRedisReady(redis),
        publish: (event) => routeOutboxEvent(event, activeQueues),
      }, options, logger, signal);
      claimed = result.claimed;
      failures = result.infrastructureFailure ? failures + 1 : 0;
    } catch {
      failures++;
    }

    if (signal.aborted) break;
    if (failures === 0 && claimed > 0) continue;
    const retryDelayMs = failures > 0
      ? calculateRetryDelay(failures, Math.min(env.OUTBOX_POLL_INTERVAL_MS, 1_000), 30_000)
      : env.OUTBOX_POLL_INTERVAL_MS;
    if (failures > 0) logger.warn("Outbox publisher will retry after an infrastructure failure", { retryDelayMs });
    try {
      await delay(retryDelayMs, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
} finally {
  const cleanup = await Promise.allSettled([
    pool.end(),
    ...(queues ? Object.values(queues).map((queue) => queue.close()) : []),
  ]);
  if (redis.isOpen) redis.destroy();
  if (cleanup.some(({ status }) => status === "rejected")) {
    logger.error("Outbox publisher could not close all connections");
    process.exitCode = 1;
  }
  logger.info("Outbox publisher stopped");
}
