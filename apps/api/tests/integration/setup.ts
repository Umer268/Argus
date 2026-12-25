import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDatabasePool, createUser, findRefreshTokenByHash, findSessionById } from "@argus/database";
import { createLogger } from "@argus/logger";
import { parseSetCookie } from "cookie";
import { parse } from "dotenv";
import type { Express } from "express";
import { runner } from "node-pg-migrate";
import { createClient } from "redis";
import supertest, { type Response } from "supertest";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { hashPassword } from "../../src/modules/auth/auth.password.js";
import { hashRefreshToken } from "../../src/modules/auth/auth.refresh-token.js";

export const authPath = "/api/v1/auth";
export const frontendOrigin = "https://app.argus.test";
export const googleClientId = "integration-test.apps.googleusercontent.com";
export const refreshCookieName = "argus_refresh_token";
export const challengeCookieName = "__Host-argus_google_challenge";

function testConnections() {
  let fileEnv: Record<string, string> = {};
  try {
    fileEnv = parse(readFileSync(new URL("../../.env.test", import.meta.url)));
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") {
      throw new Error("Unable to read apps/api/.env.test.");
    }
  }

  const databaseUrl = (process.env.ARGUS_TEST_DATABASE_URL ?? fileEnv.ARGUS_TEST_DATABASE_URL)?.trim();
  const target = databaseUrl && URL.canParse(databaseUrl) ? new URL(databaseUrl) : undefined;
  if (
    !databaseUrl || !target || !["postgres:", "postgresql:"].includes(target.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
    target.pathname !== "/argus_test" || target.search || target.hash
  ) {
    throw new Error("Set ARGUS_TEST_DATABASE_URL to a dedicated local PostgreSQL database named argus_test.");
  }

  const redisUrl = (process.env.ARGUS_TEST_REDIS_URL ?? fileEnv.ARGUS_TEST_REDIS_URL)?.trim();
  const redisTarget = redisUrl && URL.canParse(redisUrl) ? new URL(redisUrl) : undefined;
  if (
    !redisUrl || !redisTarget || !["redis:", "rediss:"].includes(redisTarget.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(redisTarget.hostname)
  ) {
    throw new Error("Set ARGUS_TEST_REDIS_URL to a dedicated local Redis instance.");
  }
  return { databaseUrl, redisUrl };
}

interface PostOptions {
  body?: object;
  cookie?: string;
  origin?: string | null;
  forwardedFor?: string;
}

export function authPost(app: Express, path: string, options: PostOptions = {}) {
  const { body = {}, cookie, origin = frontendOrigin, forwardedFor } = options;
  const request = supertest(app).post(authPath + path).type("json").send(body);
  if (origin !== null) request.set("Origin", origin);
  if (cookie) request.set("Cookie", cookie);
  if (forwardedFor) request.set("X-Forwarded-For", forwardedFor);
  return request;
}

export function responseCookie(response: Response, name = refreshCookieName) {
  const headers = response.headers["set-cookie"];
  const values: string[] = Array.isArray(headers) ? headers : [];
  const header = values.find((value) => value.startsWith(name + "="));
  if (!header) throw new Error("Expected Set-Cookie for " + name);
  const cookie = parseSetCookie(header);
  if (cookie.value === undefined) throw new Error("Expected a cookie value for " + name);
  return { ...cookie, value: cookie.value, pair: header.split(";", 1)[0] };
}

export function hasRefreshCookie(response: Response): boolean {
  const headers = response.headers["set-cookie"];
  return Array.isArray(headers) && headers.some((value: string) => value.startsWith(refreshCookieName + "="));
}

export function createIntegrationContext({
  signupOtpRecipient, productionEmail = false,
}: { signupOtpRecipient?: string; productionEmail?: boolean } = {}) {
  const emailEnabled = productionEmail || Boolean(signupOtpRecipient);
  const { databaseUrl, redisUrl } = testConnections();
  const schema = "argus_integration_" + randomBytes(8).toString("hex");
  const prefix = schema + ":";
  const signingKey = randomBytes(32);
  const admin = createDatabasePool(databaseUrl, { max: 1 });
  const db = createDatabasePool(databaseUrl, {
    application_name: schema,
    options: "-c search_path=" + schema,
  });
  const redis = createClient({
    url: redisUrl,
    keyPrefix: prefix,
    disableOfflineQueue: true,
    socket: { connectTimeout: 2_000, reconnectStrategy: false },
    commandOptions: { timeout: 2_000, rejectInFlight: true },
  });
  redis.on("error", () => {});
  const logger = createLogger("api-integration");
  logger.silent = true;
  let schemaCreated = false;
  let app: Express;

  async function clearRedisKeys() {
    for await (const keys of redis.scanIterator({ MATCH: prefix + "*" })) {
      const owned = keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
      if (owned.length > 0) await redis.del(owned);
    }
  }

  async function migrate(direction: "up" | "down", count?: number) {
    const connection = await admin.connect();
    try {
      return await runner({
        dbClient: connection,
        dir: fileURLToPath(new URL("../../../../packages/database/migrations/", import.meta.url)),
        ignorePattern: "(?![^.].*\\.sql$).*",
        schema,
        migrationsSchema: schema,
        migrationsTable: "schema_migrations",
        direction,
        count,
        singleTransaction: true,
        checkOrder: true,
        noLock: true,
        log: () => {},
      });
    } finally {
      connection.release();
    }
  }

  beforeAll(async () => {
    const { rows: [database] } = await admin.query<{ name: string }>("SELECT current_database() AS name");
    if (database?.name !== "argus_test") {
      throw new Error("The connected database must be argus_test.");
    }
    await admin.query("CREATE SCHEMA " + schema);
    schemaCreated = true;
    await migrate("up");

    const { rows: [scope] } = await db.query<{ name: string }>("SELECT current_schema() AS name");
    if (scope?.name !== schema) throw new Error("The integration schema is not active.");
    await redis.connect();

    Object.assign(process.env, {
      NODE_ENV: "production",
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      FRONTEND_ORIGIN: frontendOrigin,
      GOOGLE_CLIENT_ID: googleClientId,
      JWT_SECRET: signingKey.toString("base64url"),
      EMAIL_OTP_SECRET: emailEnabled ? randomBytes(32).toString("base64url") : "",
      EMAIL_DELIVERY_MODE: productionEmail ? "production" : signupOtpRecipient ? "test" : "disabled",
      RESEND_TEST_RECIPIENT: signupOtpRecipient ?? "",
      RESEND_API_KEY: emailEnabled ? "mock-resend-key" : "",
      EMAIL_FROM: emailEnabled ? "Argus <alerts@example.test>" : "",
      TRUST_PROXY_CIDRS: "",
      MONITORS_PER_USER_LIMIT: "20",
      EMAIL_PROVIDER_TIMEOUT_MS: "10000",
      EMAIL_OTP_TTL_SECONDS: "600",
      EMAIL_OTP_MAX_ATTEMPTS: "5",
      EMAIL_OTP_RESEND_COOLDOWN_SECONDS: "60",
      EMAIL_OTP_IP_MAX_REQUESTS: "10",
      EMAIL_OTP_IP_WINDOW_SECONDS: "3600",
      EMAIL_OTP_GLOBAL_DAILY_LIMIT: "30",
      JWT_ACCESS_TOKEN_TTL_SECONDS: "900",
      REFRESH_SESSION_TTL_SECONDS: "604800",
    });
    const { createApp } = await import("../../src/app.js");
    app = createApp(db, logger, redis);
  });

  beforeEach(async () => {
    await db.query(
      "TRUNCATE TABLE " + [
        "notifications", "incidents", "monitor_checks", "monitor_daily_stats", "outbox_events", "monitor_states", "monitors",
        "refresh_tokens", "auth_sessions", "auth_identities", "users",
      ]
        .map((table) => schema + "." + table).join(", "),
    );
    await clearRedisKeys();
  });

  afterAll(async () => {
    try {
      await db.end();
      if (schemaCreated) await admin.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      try {
        if (redis.isReady) await clearRedisKeys();
      } finally {
        if (redis.isOpen) redis.destroy();
        await admin.end();
      }
    }
  });

  async function findCookieSession(cookieValue: string) {
    const token = await findRefreshTokenByHash(db, hashRefreshToken(cookieValue));
    if (!token) throw new Error("Expected a persisted refresh-token hash.");
    const session = await findSessionById(db, token.session_id);
    if (!session) throw new Error("Expected a session for the refresh token.");
    return { token, session };
  }

  return {
    get app() { return app; },
    db, redis, databaseUrl, redisUrl, logger, signingKey, schema, findCookieSession, migrate,
    async createPasswordUser({ email, name, password }: { email: string; name: string; password: string }) {
      return createUser(db, { email, name, password_hash: await hashPassword(password) });
    },
    post: (path: string, options?: PostOptions) => authPost(app, path, options),
  };
}
