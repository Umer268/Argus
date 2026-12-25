import { parseArgs } from "node:util";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { env } from "./config/env.js";
import { loadRetentionConfig } from "./config/retention.env.js";
import { runRetention } from "./retention.service.js";

const logger = createLogger("retention");
const startedAt = performance.now();
const durationMs = () => Math.round(performance.now() - startedAt);

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean", default: false } } });
  const options = loadRetentionConfig();
  const shutdown = new AbortController();
  const requestShutdown = (signal: NodeJS.Signals) => {
    if (shutdown.signal.aborted) return;
    logger.info("Retention shutdown requested", { signal });
    shutdown.abort();
  };
  process.on("SIGINT", requestShutdown);
  process.on("SIGTERM", requestShutdown);

  const pool = createDatabasePool(env.DATABASE_URL, {
    application_name: "argus-retention",
    max: 1,
    statement_timeout: 30_000,
    options: "-c lock_timeout=5000",
    onError: () => logger.error("Idle PostgreSQL connection failed."),
  });
  try {
    logger.info("Retention run started", { ...options, dryRun: values["dry-run"] });
    const result = await runRetention(pool, {
      ...options, dryRun: values["dry-run"], signal: shutdown.signal,
      onBatch: (progress) => logger.info("Retention batch committed", progress),
    });
    logger.info("Retention run finished", { ...result, durationMs: durationMs() });
  } finally {
    process.removeListener("SIGINT", requestShutdown);
    process.removeListener("SIGTERM", requestShutdown);
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  const errorCode = typeof error === "object" && error !== null && "code" in error &&
    typeof error.code === "string" && /^[0-9A-Z_]{1,40}$/.test(error.code) ? error.code : undefined;
  if (error instanceof Error && error.message.startsWith("Invalid retention configuration.")) {
    logger.error(error.message);
  }
  logger.error("Retention run failed", { errorCode, durationMs: durationMs() });
  process.exitCode = 1;
}
