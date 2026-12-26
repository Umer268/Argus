import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { env } from "./config/env.js";
import { loadRetentionConfig } from "./config/retention.env.js";
import { runRetention } from "./retention.service.js";

const logger = createLogger("retention");

export function createRetentionTask() {
  const options = loadRetentionConfig();
  const pool = createDatabasePool(env.DATABASE_URL, {
    application_name: "argus-retention",
    max: 1,
    statement_timeout: 30_000,
    options: "-c lock_timeout=5000",
    onError: () => logger.error("Idle PostgreSQL connection failed."),
  });

  return {
    async run(execution: { now?: Date; dryRun?: boolean; signal?: AbortSignal }) {
      const startedAt = performance.now();
      logger.info("Retention run started", { ...options, dryRun: execution.dryRun ?? false });
      const result = await runRetention(pool, {
        ...options, ...execution,
        onBatch: (progress) => logger.info("Retention batch committed", progress),
      });
      const details = { ...result, durationMs: Math.round(performance.now() - startedAt) };
      if (result.status === "batch_limit") logger.warn("Retention run reached its batch limit", details);
      else logger.info("Retention run finished", details);
    },
    close: () => pool.end(),
  };
}

export function logRetentionFailure(error: unknown): void {
  const errorCode = typeof error === "object" && error !== null && "code" in error &&
    typeof error.code === "string" && /^[0-9A-Z_]{1,40}$/.test(error.code) ? error.code : undefined;
  if (error instanceof Error && error.message.startsWith("Invalid retention configuration.")) {
    logger.error(error.message);
  }
  logger.error("Retention run failed", { errorCode });
}
