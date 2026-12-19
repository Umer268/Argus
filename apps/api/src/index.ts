import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { createApp } from "./app.js";
import { env } from "./config/env.js";

const logger = createLogger("api");
const pool = createDatabasePool(env.DATABASE_URL, {
  max: env.DB_POOL_MAX,
  onError: () => logger.error("Idle PostgreSQL connection failed."),
});
const app = createApp(pool, logger);
const server = app.listen(env.PORT, () => {
  logger.info("API server listening", { port: env.PORT });
});

let shuttingDown = false;

async function finishShutdown(httpError?: Error): Promise<void> {
  if (httpError) {
    logger.error("HTTP server shutdown failed.");
    process.exitCode = 1;
  }
  try {
    await pool.end();
  } catch {
    logger.error("PostgreSQL pool shutdown failed.");
    process.exitCode = 1;
  }
  if (!process.exitCode) {
    logger.info("API server stopped");
  }
}

function shutdown(signal?: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info("Shutting down API server", signal ? { signal } : {});
  const timeout = setTimeout(() => {
    logger.warn("Closing remaining API connections after shutdown timeout");
    server.closeAllConnections();
  }, 10_000);
  timeout.unref();

  server.close((error) => {
    clearTimeout(timeout);
    void finishShutdown(error);
  });
}

server.on("error", () => {
  logger.error("API server error.");
  process.exitCode = 1;
  shutdown();
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
