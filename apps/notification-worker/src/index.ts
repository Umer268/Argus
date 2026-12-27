import { randomUUID } from "node:crypto";
import { createDatabasePool, finalizeExhaustedNotifications } from "@argus/database";
import { getEmailProvider } from "@argus/email";
import { createLogger } from "@argus/logger";
import {
  connectProducerRedis, createNotificationWorker, createProducerRedisConnection, createWorkerRedisConnection, outboxJobIdSchema,
} from "@argus/queue";
import { incidentBudgetOverheadMs, loadNotificationWorkerConfig, type NotificationWorkerConfig } from "./config/env.js";
import { withIncidentEmailBudget } from "./incident-email-budget.js";
import { createNotificationProcessor } from "./notification.processor.js";
import { createNotificationService } from "./notification.service.js";

const logger = createLogger("notification-worker");
const finalizationIntervalMs = 30_000;
const finalizationBatchSize = 100;

function startWorker(config: Exclude<NotificationWorkerConfig, { EMAIL_DELIVERY_MODE: "disabled" }>) {
  const provider = getEmailProvider(config);
  const budget = config.EMAIL_DELIVERY_MODE === "production" ? createProducerRedisConnection(config.REDIS_URL, 1_000) : undefined;
  let connecting: Promise<void> | undefined;
  budget?.on("error", () => logger.warn("Incident email budget Redis connection failed"));
  const delivery = config.EMAIL_DELIVERY_MODE === "test"
    ? { mode: "test" as const, recipient: config.RESEND_TEST_RECIPIENT, sender: config.EMAIL_FROM, provider }
    : {
      mode: "production" as const, sender: config.EMAIL_FROM,
      provider: withIncidentEmailBudget(provider, async () => {
        if (!budget) throw new Error("Incident email budget is unavailable");
        if (!budget.isReady) {
          connecting ??= connectProducerRedis(budget).finally(() => { connecting = undefined; });
          await connecting;
        }
        return budget;
      }, { daily: config.INCIDENT_EMAIL_DAILY_LIMIT, monthly: config.INCIDENT_EMAIL_30_DAY_LIMIT }),
    };
  const workerId = `notification-worker:${randomUUID()}`;
  logger.defaultMeta = { ...logger.defaultMeta, workerId };
  const db = createDatabasePool(config.DATABASE_URL, {
    application_name: workerId, max: config.DB_POOL_MAX, statement_timeout: 5_000, query_timeout: 6_000,
    onError: () => logger.error("Idle notification PostgreSQL connection failed"),
  });
  const connection = createWorkerRedisConnection(config.REDIS_URL, () => logger.warn("Notification Redis connection failed"));
  const limits = {
    maxAttempts: config.NOTIFICATION_MAX_ATTEMPTS,
    providerTimeoutMs: config.EMAIL_PROVIDER_TIMEOUT_MS + (budget ? incidentBudgetOverheadMs : 0),
  };
  const deliver = createNotificationService({
    db, ...limits, claimDurationMs: config.NOTIFICATION_CLAIM_DURATION_MS, retryBaseMs: config.NOTIFICATION_RETRY_BASE_MS,
    delivery, frontendOrigin: config.FRONTEND_ORIGIN,
  });
  const worker = createNotificationWorker(connection, createNotificationProcessor(deliver, logger), {
    name: workerId, concurrency: config.NOTIFICATION_WORKER_CONCURRENCY,
    rateLimitMax: config.NOTIFICATION_RATE_LIMIT_MAX, rateLimitDurationMs: config.NOTIFICATION_RATE_LIMIT_DURATION_MS,
    lockDuration: 30_000, stalledInterval: 30_000, maxStalledCount: limits.maxAttempts,
  });

  worker.on("error", () => logger.error("Notification worker error"));
  worker.on("completed", (job, result) => logger.info("Notification job completed", {
    jobId: outboxJobIdSchema.safeParse(job.id).data, status: result.status,
    durationMs: job.finishedOn && job.processedOn ? Math.max(0, job.finishedOn - job.processedOn) : undefined,
  }));
  worker.on("stalled", (jobId) => logger.warn("Notification job stalled", { jobId: outboxJobIdSchema.safeParse(jobId).data }));
  worker.on("failed", (job) => logger.warn("Notification queue failure may need reconciliation", {
    jobId: outboxJobIdSchema.safeParse(job?.id).data, attemptsMade: job?.attemptsMade,
  }));
  worker.once("ready", () => logger.info("Notification worker ready", { concurrency: worker.concurrency }));

  let finalization: Promise<void> | undefined;
  function sweep() {
    finalization ??= finalizeExhaustedNotifications(db, { ...limits, batchSize: finalizationBatchSize })
      .then((count) => { if (count) logger.info("Finalized exhausted notifications", { count }); })
      .catch(() => { logger.error("Notification finalization failed"); })
      .finally(() => { finalization = undefined; });
  }
  const timer = setInterval(sweep, finalizationIntervalMs);
  sweep();

  const running = worker.run();
  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(timer);
    logger.info("Draining notification worker");
    const deadline = setTimeout(() => {
      logger.error("Notification worker shutdown deadline exceeded");
      process.exit(1);
    }, limits.providerTimeoutMs + 20_000);
    try {
      const drained = await Promise.allSettled([worker.close(), running, finalization]);
      const closed = await Promise.allSettled([
        Promise.resolve().then(() => connection.disconnect()), db.end(),
        Promise.resolve().then(() => { if (budget?.isOpen) budget.destroy(); }),
      ]);
      if ([...drained, ...closed].some(({ status }) => status === "rejected")) {
        logger.error("Notification worker did not shut down cleanly");
        process.exitCode = 1;
      }
    } finally {
      clearTimeout(deadline);
    }
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  void running.catch(() => {
    logger.error("Notification polling failed");
    process.exitCode = 1;
    void shutdown();
  });
}

function main() {
  let config: NotificationWorkerConfig;
  try {
    config = loadNotificationWorkerConfig();
  } catch (error) {
    logger.error(error instanceof Error ? error.message : "Could not load notification worker configuration");
    process.exitCode = 1;
    return;
  }
  if (config.EMAIL_DELIVERY_MODE === "disabled") {
    logger.info("Notification delivery is disabled");
    return;
  }
  try {
    startWorker(config);
  } catch {
    logger.error("Notification worker could not start");
    process.exitCode = 1;
  }
}

main();
