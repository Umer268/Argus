import { createServer } from "node:http";
import { setImmediate as defer } from "node:timers/promises";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { createClient } from "redis";
import { createApp } from "./app.js";
import { emailProviderTimeoutMs, env } from "./config/env.js";

const logger = createLogger("api");
const pool = createDatabasePool(env.DATABASE_URL, {
  max: env.DB_POOL_MAX,
  statement_timeout: 10_000,
  query_timeout: 11_000,
  onError: () => logger.error("Idle PostgreSQL connection failed."),
});
const redis = createClient({
  url: env.REDIS_URL,
  disableOfflineQueue: true,
  socket: { connectTimeout: 5_000 },
  commandOptions: { timeout: 5_000, rejectInFlight: true },
});
redis.on("error", () => logger.error("Redis connection failed."));

let shuttingDown = false;
void redis.connect().catch(() => {
  if (!shuttingDown) logger.error("Redis startup connection failed.");
});

const deliveries = new Set<Promise<void>>();
const app = createApp(pool, logger, redis, () => shuttingDown, (deliver) => {
  const task = defer().then(deliver).catch(() => {}).finally(() => deliveries.delete(task));
  deliveries.add(task);
});
const server = createServer({
  requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 1_000,
  keepAliveTimeout: 5_000, maxHeaderSize: 16 * 1024,
}, app);
server.setTimeout(30_000, (socket) => socket.destroy());
server.listen(env.PORT, env.API_HOST, () => {
  logger.info("API server listening", { port: env.PORT });
});

async function finishShutdown(httpError?: Error): Promise<void> {
  if (httpError) {
    logger.error("HTTP server shutdown failed.");
    process.exitCode = 1;
  }
  await Promise.allSettled(deliveries);
  try {
    if (redis.isOpen) redis.destroy();
  } catch {
    logger.error("Redis connection shutdown failed.");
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
  const drainTimeout = setTimeout(() => {
    logger.warn("Closing remaining API connections after shutdown timeout");
    server.closeAllConnections();
  }, 10_000);
  drainTimeout.unref();
  const deadline = setTimeout(() => {
    logger.error("API shutdown deadline exceeded");
    process.exit(1);
  }, 25_000 + emailProviderTimeoutMs);
  deadline.unref();

  server.close((error) => {
    clearTimeout(drainTimeout);
    void finishShutdown(error).finally(() => clearTimeout(deadline));
  });
}

server.on("error", () => {
  logger.error("API server error.");
  process.exitCode = 1;
  shutdown();
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
