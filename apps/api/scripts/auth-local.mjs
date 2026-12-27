import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createDatabasePool } from "@argus/database";
import { createLogger } from "@argus/logger";
import { parse } from "dotenv";
import express from "express";
import { createClient } from "redis";

const host = "127.0.0.2";
const port = 5181;
const origin = `http://${host}:${port}`;
const web = fileURLToPath(new URL("../../web/dist/", import.meta.url));
const index = fileURLToPath(new URL("../../web/dist/index.html", import.meta.url));
const databaseName = "argus_auth_local";

async function siteAlreadyRunning() {
  try {
    const options = { signal: AbortSignal.timeout(3000), redirect: "error" };
    const health = await fetch(origin + "/health/ready", options);
    if (!health.ok || (await health.json()).status !== "ready") return false;
    const page = await fetch(origin + "/signup", options);
    return page.ok && (await page.text()) === readFileSync(index, "utf8");
  } catch {
    return false;
  }
}

async function start() {
  const settings = parse(readFileSync(new URL("../../../.env", import.meta.url)));
  const database = new URL(settings.DATABASE_URL);
  if (settings.NODE_ENV !== "development" || settings.EMAIL_DELIVERY_MODE !== "test" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(database.hostname) ||
      database.search || database.hash || database.pathname === "/" + databaseName) {
    throw new Error("Expected local development settings and Resend test mode.");
  }

  // Override only this process. The API loads test settings without reading the development .env again.
  database.pathname = "/" + databaseName;
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: database.href,
    REDIS_URL: "redis://127.0.0.1:56380",
    FRONTEND_ORIGIN: origin,
    API_DOCS_ENABLED: "false",
    TRUST_PROXY_CIDRS: "",
    JWT_SECRET: randomBytes(32).toString("base64url"),
    EMAIL_OTP_SECRET: randomBytes(32).toString("base64url"),
    EMAIL_DELIVERY_MODE: "test",
    EMAIL_FROM: settings.EMAIL_FROM,
    RESEND_TEST_RECIPIENT: settings.RESEND_TEST_RECIPIENT,
    RESEND_API_KEY: settings.RESEND_API_KEY,
    RESEND_DEBUG: "false",
  });
  const { env } = await import("../dist/config/env.js");
  const { createApp } = await import("../dist/app.js");
  const logger = createLogger("auth-local");
  const pool = createDatabasePool(env.DATABASE_URL);
  const redis = createClient({ url: env.REDIS_URL, disableOfflineQueue: true, socket: { reconnectStrategy: false } });
  redis.on("error", () => logger.error("Local Redis connection failed."));

  try {
    const { rows: [target] } = await pool.query(
      "SELECT current_database() AS name, count(*) AS migrations FROM public.schema_migrations",
    );
    if (target.name !== databaseName || Number(target.migrations) === 0) throw new Error("Invalid test database.");
    await redis.connect();
    await redis.ping();
    const app = express();
    app.use((request, response, next) => {
      if (request.headers.host !== `${host}:${port}` ||
          (request.method === "POST" && request.headers.origin !== origin)) {
        response.sendStatus(403);
        return;
      }
      next();
    });
    app.use(createApp(pool, logger, redis));
    app.use(express.static(web));
    app.get(["/signup", "/signin", "/forgot-password", "/reset-password", "/app", "/app/*path"],
      (_request, response) => response.sendFile(index));
    const server = createServer(app);
    server.listen(port, host);
    await once(server, "listening");
    console.log(`Local authentication test: ${origin}/signup`);
    server.on("error", () => {
      logger.error("Failed to listen on the local authentication test address.");
      process.exitCode = 1;
      redis.destroy();
      void pool.end();
    });
    const stop = () => server.close(() => {
      redis.destroy();
      void pool.end();
    });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    if (redis.isOpen) redis.destroy();
    await pool.end();
    if (error.code === "EADDRINUSE") {
      if (await siteAlreadyRunning()) {
        console.log(`Local authentication test is already running: ${origin}/signup`);
        return;
      }
      console.error(`${origin} is in use. The local authentication site could not be verified.`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

start().catch(() => {
  console.error("Cannot start local authentication test. Check the local database, Redis, builds and test email settings.");
  process.exitCode = 1;
});
