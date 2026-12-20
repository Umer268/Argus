import { randomBytes } from "node:crypto";
import { createDatabasePool, findUserCredentialsByEmail } from "@argus/database";
import { SignJWT } from "jose";
import supertest from "supertest";
import { expect, test } from "vitest";
import { verifyPassword } from "../../src/modules/auth/auth.password.js";
import { generateRefreshToken, hashRefreshToken } from "../../src/modules/auth/auth.refresh-token.js";
import {
  authPath, authPost, createIntegrationContext, frontendOrigin, hasRefreshCookie, refreshCookieName, responseCookie,
} from "./setup.js";

const api = createIntegrationContext();
const credentials = { email: "password@example.test", password: "synthetic-password-for-auth" };
const registration = { ...credentials, name: "Password User" };

async function register() {
  return (await api.post("/signup", { body: registration }).expect(201)).body;
}

async function login() {
  const response = await api.post("/login", { body: credentials }).expect(200);
  return { body: response.body, cookie: responseCookie(response) };
}

test("signup normalizes the email, stores a password hash and returns public user fields", async () => {
  const response = await api.post("/signup", {
    body: { ...registration, email: " PASSWORD@EXAMPLE.TEST " },
  }).expect(201);
  expect(response.body.email).toBe(credentials.email);
  expect(Object.keys(response.body).sort()).toEqual([
    "avatar_url", "created_at", "email", "id", "name", "updated_at",
  ]);
  expect(hasRefreshCookie(response)).toBe(false);
  const stored = await findUserCredentialsByEmail(api.db, credentials.email);
  expect(stored?.id).toBe(response.body.id);
  expect(Boolean(stored?.password_hash != null && stored.password_hash !== credentials.password)).toBe(true);
  expect(await verifyPassword(credentials.password, stored!.password_hash!)).toBe(true);
  expect((await api.db.query("SELECT id FROM auth_sessions")).rowCount).toBe(0);
});

test("duplicate normalized signup email returns 409", async () => {
  await register();
  await api.post("/signup", { body: { ...registration, email: " PASSWORD@EXAMPLE.TEST " } })
    .expect(409, { error: "account_already_exists" });
});

test("invalid signup input returns 400 without registering a user", async () => {
  await api.post("/signup", { body: { ...registration, password: "short" } }).expect(400);
  expect(await findUserCredentialsByEmail(api.db, credentials.email)).toBeNull();
});

test("password login returns an access token and a secure cookie backed by a hashed refresh token", async () => {
  const user = await register();
  const { body, cookie } = await login();
  expect(Object.keys(body).sort()).toEqual(["accessToken", "user"]);
  expect(body.user).toEqual(user);
  expect(Number.isInteger(cookie.maxAge) && cookie.maxAge! > 604_790 && cookie.maxAge! <= 604_800).toBe(true);
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: authPath });
  expect(cookie.domain).toBeUndefined();
  const { token, session } = await api.findCookieSession(cookie.value);
  expect(session.user_id).toBe(user.id);
  expect(session.revoked_at).toBeNull();
  expect(token.consumed_at).toBeNull();
  expect(Boolean(token.token_hash === hashRefreshToken(cookie.value) && token.token_hash !== cookie.value)).toBe(true);
  const { verifyAccessToken } = await import("../../src/modules/auth/auth.token.js");
  const payload = await verifyAccessToken(body.accessToken);
  expect(payload.exp - payload.iat).toBe(900);
});

test("incorrect passwords and unregistered emails receive the same 401 without a session", async () => {
  await register();
  const wrongPassword = await api.post("/login", {
    body: { ...credentials, password: "wrong-password" },
  }).expect(401);
  const unknownEmail = await api.post("/login", {
    body: { ...credentials, email: "unregistered@example.test" },
  }).expect(401);
  expect(wrongPassword.body).toEqual(unknownEmail.body);
  expect(hasRefreshCookie(wrongPassword)).toBe(false);
  expect(hasRefreshCookie(unknownEmail)).toBe(false);
  expect((await api.db.query("SELECT id FROM auth_sessions")).rowCount).toBe(0);
});

test("a valid access token reads the current user without disclosing credentials", async () => {
  const user = await register();
  const { body } = await login();
  await supertest(api.app).get(authPath + "/me")
    .set("Authorization", "Bearer " + body.accessToken)
    .expect(200, user)
    .expect("Cache-Control", "no-store");
});

test.each(["missing", "malformed", "expired", "incorrectly signed"])(
  "%s access tokens are rejected",
  async (kind) => {
    const get = supertest(api.app).get(authPath + "/me");
    if (kind === "malformed") {
      get.set("Authorization", "Bearer not-a-jwt");
    } else if (kind !== "missing") {
      const user = await register();
      const now = Math.floor(Date.now() / 1_000);
      const signingKey = kind === "incorrectly signed" ? randomBytes(32) : api.signingKey;
      const token = await new SignJWT()
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("argus")
        .setAudience("argus-api")
        .setSubject(user.id)
        .setIssuedAt(now - 90)
        .setExpirationTime(kind === "expired" ? now - 1 : now + 60)
        .sign(signingKey);
      get.set("Authorization", "Bearer " + token);
    }
    await get.expect(401, { error: "unauthorized" }).expect("WWW-Authenticate", "Bearer");
  },
);

test("refresh returns a new access token and cookie, consumes the old token, and retains absolute expiry", async () => {
  await register();
  const initial = await login();
  const { session } = await api.findCookieSession(initial.cookie.value);
  const { rows: [updated] } = await api.db.query<{ expires_at: Date }>(
    "UPDATE auth_sessions SET expires_at = now() + interval '2 minutes' WHERE id = $1 RETURNING expires_at",
    [session.id],
  );
  const startedAt = Date.now();
  const response = await api.post("/refresh", { cookie: initial.cookie.pair }).expect(200);
  const replacement = responseCookie(response);
  expect(Object.keys(response.body)).toEqual(["accessToken"]);
  expect(Boolean(response.body.accessToken !== initial.body.accessToken)).toBe(true);
  expect(Boolean(replacement.value !== initial.cookie.value)).toBe(true);
  const old = await api.findCookieSession(initial.cookie.value);
  const rotated = await api.findCookieSession(replacement.value);
  expect(old.token.consumed_at).toBeInstanceOf(Date);
  expect(rotated.token.consumed_at).toBeNull();
  expect(rotated.session.id).toBe(session.id);
  expect(rotated.session.expires_at).toEqual(updated.expires_at);
  expect(replacement.maxAge).toBeLessThanOrEqual(Math.floor((updated.expires_at.getTime() - startedAt) / 1_000));
  expect(replacement.maxAge).toBeGreaterThan(0);
});

test("replay revocation survives the HTTP error and invalidates the replacement", async () => {
  await register();
  const { cookie } = await login();
  const rotated = responseCookie(await api.post("/refresh", { cookie: cookie.pair }).expect(200));
  const rejected = await api.post("/refresh", { cookie: cookie.pair }).expect(401);
  expect(responseCookie(rejected).expires?.getTime()).toBe(0);
  expect((await api.findCookieSession(cookie.value)).session.revoked_at).toBeInstanceOf(Date);
  await api.post("/refresh", { cookie: rotated.pair }).expect(401);
});

test("simultaneous refreshes serialize and cannot leave multiple valid replacements", async () => {
  await register();
  const { cookie } = await login();
  const { session } = await api.findCookieSession(cookie.value);
  const lock = await api.db.connect();
  let pending: Promise<supertest.Response[]> | undefined;
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM auth_sessions WHERE id = $1 FOR UPDATE", [session.id]);
    pending = Promise.all([
      api.post("/refresh", { cookie: cookie.pair }),
      api.post("/refresh", { cookie: cookie.pair }),
    ]);
    await expect.poll(async () => {
      const { rows: [activity] } = await api.db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pg_stat_activity " +
        "WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE%'",
        [api.schema],
      );
      return activity.count;
    }, { timeout: 4_000 }).toBe(2);
  } finally {
    try {
      await lock.query("ROLLBACK");
    } finally {
      lock.release();
      await pending?.catch(() => {});
    }
  }

  const responses = await pending!;
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 401]);
  const issued = responseCookie(responses.find(({ status }) => status === 200)!);
  const { rows: [counts] } = await api.db.query(
    "SELECT count(*)::int AS total, count(*) FILTER (WHERE consumed_at IS NULL)::int AS unconsumed " +
    "FROM refresh_tokens WHERE session_id = $1", [session.id],
  );
  expect(counts).toEqual({ total: 2, unconsumed: 1 });
  expect((await api.findCookieSession(issued.value)).session.revoked_at).toBeInstanceOf(Date);
  await api.post("/refresh", { cookie: issued.pair }).expect(401);
});

test("logout is idempotent, revokes only the supplied session, and blocks its refresh", async () => {
  await register();
  const first = await login();
  const second = await login();
  for (const cookie of [first.cookie.pair, first.cookie.pair, undefined, refreshCookieName + "=" + generateRefreshToken()]) {
    const response = await api.post("/logout", { cookie }).expect(204).expect("Cache-Control", "no-store");
    expect(responseCookie(response)).toMatchObject({
      httpOnly: true, path: authPath, secure: true, sameSite: "lax", expires: new Date(0),
    });
  }
  expect((await api.findCookieSession(first.cookie.value)).session.revoked_at).toBeInstanceOf(Date);
  expect((await api.findCookieSession(second.cookie.value)).session.revoked_at).toBeNull();
  await api.post("/refresh", { cookie: first.cookie.pair }).expect(401);
  await api.post("/refresh", { cookie: second.cookie.pair }).expect(200);
});

test("expired sessions cannot be refreshed and their cookie is cleared", async () => {
  await register();
  const { cookie } = await login();
  const { session } = await api.findCookieSession(cookie.value);
  await api.db.query(
    "UPDATE auth_sessions SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE id = $1",
    [session.id],
  );
  const response = await api.post("/refresh", { cookie: cookie.pair }).expect(401);
  expect(responseCookie(response).expires?.getTime()).toBe(0);
  expect((await api.findCookieSession(cookie.value)).token.consumed_at).toBeNull();
});

test.each(["missing", "malformed", "unknown"])("%s refresh cookies return 401 and are cleared", async (kind) => {
  const cookie = kind === "missing" ? undefined
    : refreshCookieName + "=" + (kind === "malformed" ? "invalid" : generateRefreshToken());
  const response = await api.post("/refresh", { cookie }).expect(401);
  expect(response.body).toEqual({ error: "invalid_refresh_token" });
  expect(responseCookie(response).expires?.getTime()).toBe(0);
});

test("database errors preserve the cookie without reporting refresh or logout success", async () => {
  await register();
  const { cookie } = await login();
  const closedPool = createDatabasePool(api.databaseUrl);
  await closedPool.end();
  const { createApp } = await import("../../src/app.js");
  const unavailable = createApp(closedPool, api.logger, api.redis);
  for (const path of ["/refresh", "/logout"]) {
    const response = await authPost(unavailable, path, { cookie: cookie.pair }).expect(500);
    expect(hasRefreshCookie(response)).toBe(false);
    expect(response.body).toEqual({ error: "internal_server_error" });
  }
  const active = await api.findCookieSession(cookie.value);
  expect(active.session.revoked_at).toBeNull();
  expect(active.token.consumed_at).toBeNull();
});

test.each(["/login", "/google/challenge", "/google", "/refresh", "/logout"])(
  "%s requires the configured origin and sets no-store",
  async (path) => {
    for (const origin of [null, "null", frontendOrigin + ".invalid"]) {
      const response = await api.post(path, { origin }).expect(403).expect("Cache-Control", "no-store");
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      expect(hasRefreshCookie(response)).toBe(false);
    }
    await supertest(api.app).options(authPath + path)
      .set("Origin", frontendOrigin)
      .set("Access-Control-Request-Method", "POST")
      .expect("Access-Control-Allow-Origin", frontendOrigin)
      .expect("Access-Control-Allow-Credentials", "true")
      .expect(204);
    await supertest(api.app).post(authPath + path).set("Origin", frontendOrigin).type("text").send("plain text")
      .expect("Cache-Control", "no-store").expect(415);
  },
);

test("refresh and logout reject credentials in a JSON body", async () => {
  for (const path of ["/refresh", "/logout"]) {
    const response = await api.post(path, { body: { refreshToken: "body-fixture" } }).expect(400);
    expect(hasRefreshCookie(response)).toBe(false);
  }
});
