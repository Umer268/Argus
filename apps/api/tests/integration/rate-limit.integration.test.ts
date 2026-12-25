import { createHash } from "node:crypto";
import { createClient } from "redis";
import supertest, { type Response } from "supertest";
import { beforeAll, expect, test } from "vitest";
import { createRateLimiter } from "../../src/middleware/rate-limit.js";
import { authPost, createIntegrationContext, hasRefreshCookie, responseCookie } from "./setup.js";

const api = createIntegrationContext();
const windowMs = 3_000;
const password = "synthetic-password-for-auth";
const registeredEmail = "registered@example.test";

beforeAll(() => {
  for (const name of ["first", "second"]) {
    api.app.post("/test-limits/" + name + "/:identifier", createRateLimiter(api.redis, {
      namespace: "integration:" + name,
      maxRequests: 2,
      windowMs,
      identifier: (request) => request.params.identifier as string,
    }), (_request, response) => { response.status(204).end(); });
  }
});

function rateKey(namespace: string, identifier: string): string {
  return "argus:ratelimit:" + namespace + ":" + createHash("sha256").update(identifier).digest("hex");
}

function requestLimit(identifier: string, namespace = "first") {
  return supertest(api.app).post("/test-limits/" + namespace + "/" + identifier);
}

function expectLimited(response: Response): number {
  expect(response.status).toBe(429);
  expect(response.body).toEqual({ error: "rate_limit_exceeded" });
  const retryAfter = Number(response.headers["retry-after"]);
  expect(Number.isInteger(retryAfter) && retryAfter > 0).toBe(true);
  return retryAfter;
}

async function registerPasswordUser() {
  await api.createPasswordUser({ email: registeredEmail, password, name: "Rate Test" });
}

test("requests at the limit succeed and excessive requests return 429 with remaining Retry-After", async () => {
  const key = rateKey("integration:first", "window");
  await requestLimit("window").expect(204);
  const expiresAt = await api.redis.pExpireTime(key);
  await requestLimit("window").expect(204);
  const before = await api.redis.pTTL(key);
  const retryAfter = expectLimited(await requestLimit("window"));
  const after = await api.redis.pTTL(key);
  expect(before).toBeLessThanOrEqual(windowMs);
  expect(retryAfter).toBeLessThanOrEqual(Math.max(1, Math.ceil(before / 1_000)));
  expect(retryAfter).toBeGreaterThanOrEqual(Math.max(1, Math.ceil(after / 1_000)));
  expect(await api.redis.pExpireTime(key)).toBe(expiresAt);
  expect(await api.redis.get(key)).toBe("2");
});

test("a window expires and its next admission starts a fresh count", async () => {
  const key = rateKey("integration:first", "expiring");
  await requestLimit("expiring").expect(204);
  await requestLimit("expiring").expect(204);
  expectLimited(await requestLimit("expiring"));
  await api.redis.pExpire(key, 40);
  await expect.poll(() => api.redis.exists(key)).toBe(0);
  await requestLimit("expiring").expect(204);
  expect(await api.redis.get(key)).toBe("1");
});

test("Redis recovers a missing TTL while identifiers and namespaces remain independent", async () => {
  const key = rateKey("integration:first", "same");
  await api.redis.set(key, "2");
  expect(await api.redis.pTTL(key)).toBe(-1);
  expectLimited(await requestLimit("same"));
  const repaired = await api.redis.pExpireTime(key);
  expect(repaired).toBeGreaterThan(0);
  expectLimited(await requestLimit("same"));
  expect(await api.redis.pExpireTime(key)).toBe(repaired);
  await requestLimit("other").expect(204);
  await requestLimit("same", "second").expect(204);
  expect(await api.redis.get(rateKey("integration:first", "other"))).toBe("1");
  expect(await api.redis.get(rateKey("integration:second", "same"))).toBe("1");
});

test("concurrent requests get only the configured number of admissions", async () => {
  const responses = await Promise.all(Array.from({ length: 24 }, () => requestLimit("concurrent")));
  expect(responses.filter(({ status }) => status === 204)).toHaveLength(2);
  for (const response of responses.filter(({ status }) => status !== 204)) {
    expectLimited(response);
  }
  expect(await api.redis.get(rateKey("integration:first", "concurrent"))).toBe("2");
});

test("password login counts both IP and normalized email without revealing account existence", async () => {
  await registerPasswordUser();
  const unknownEmail = "unregistered@example.test";
  const wrongPassword = "incorrect-password";
  for (let attempt = 0; attempt < 20; attempt++) {
    const knownEmail = attempt % 2 === 0 ? " " + registeredEmail.toUpperCase() + " " : registeredEmail;
    const [known, unknown] = await Promise.all([knownEmail, unknownEmail].map((email) => api.post("/login", {
      body: { email, password: wrongPassword },
    }).expect(401)));
    expect(known.body).toEqual(unknown.body);
  }
  for (const email of [registeredEmail, unknownEmail]) {
    expectLimited(await api.post("/login", { body: { email, password: wrongPassword } }));
    expect(await api.redis.get(rateKey("auth:login:email", email))).toBe("20");
    expect(await api.redis.exists("argus:ratelimit:auth:login:email:" + email)).toBe(0);
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    await api.post("/login", { body: { email: "invalid-body@example.test" }, forwardedFor: "192.0.2." + (attempt + 1) })
      .expect(400);
  }
  expect(await api.redis.exists(rateKey("auth:login:email", "invalid-body@example.test"))).toBe(0);
  expectLimited(await api.post("/login", {
    body: { email: "fresh@example.test", password: wrongPassword }, forwardedFor: "203.0.113.12",
  }));
  expect(await api.redis.get(rateKey("auth:login:ip", "127.0.0.1"))).toBe("50");
  expect(await api.redis.exists(rateKey("auth:login:email", "fresh@example.test"))).toBe(0);
});

test.each([
  ["/signup", "auth:signup:ip", 5, 60 * 60_000],
  ["/signup/request-otp", "auth:signup:otp:ip", 10, 60 * 60_000],
  ["/google/challenge", "auth:google:challenge:ip", 30, 15 * 60_000],
  ["/google", "auth:google:login:ip", 30, 15 * 60_000],
  ["/refresh", "auth:refresh:ip", 60, 60_000],
] as const)("%s enforces its independent IP allowance", async (path, namespace, limit, ttl) => {
  const key = rateKey(namespace, "127.0.0.1");
  await api.redis.set(key, String(limit - 1), { expiration: { type: "PX", value: ttl } });
  expect((await api.post(path)).status).toBeLessThan(429);
  expect(await api.redis.get(key)).toBe(String(limit));
  expectLimited(await api.post(path));
});

test("an unavailable Redis connection fails closed without preventing logout", async () => {
  await registerPasswordUser();
  const login = await api.post("/login", { body: { email: registeredEmail, password } }).expect(200);
  const cookie = responseCookie(login);
  const disconnected = createClient({ url: api.redisUrl, disableOfflineQueue: true });
  const { createApp } = await import("../../src/app.js");
  const offline = createApp(api.db, api.logger, disconnected);
  for (const path of ["/signup", "/signup/request-otp", "/login", "/google/challenge", "/google", "/refresh"]) {
    const response = await authPost(offline, path, { cookie: cookie.pair }).expect(503);
    expect(response.body).toEqual({ error: "rate_limit_unavailable" });
    expect(hasRefreshCookie(response)).toBe(false);
  }
  await authPost(offline, "/logout", { cookie: cookie.pair }).expect(204);
  expect((await api.findCookieSession(cookie.value)).session.revoked_at).toBeInstanceOf(Date);
});
