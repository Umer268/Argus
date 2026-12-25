import { findIdentityByProvider } from "@argus/database";
import { LoginTicket, OAuth2Client, type VerifyIdTokenOptions } from "google-auth-library";
import supertest from "supertest";
import { expect, test, vi } from "vitest";
import {
  authPath, challengeCookieName, createIntegrationContext, googleClientId, hasRefreshCookie, responseCookie,
} from "./setup.js";

const api = createIntegrationContext();
const email = "google@example.test";
const subject = "synthetic-google-subject";
const verifier: { verifyIdToken(options: VerifyIdTokenOptions): Promise<LoginTicket> } = OAuth2Client.prototype;

async function challenge() {
  const response = await api.post("/google/challenge").expect(200).expect("Cache-Control", "no-store");
  const cookie = responseCookie(response, challengeCookieName);
  const nonce: string = response.body.nonce;
  return { cookie, nonce, redisKey: "auth:google:challenge:" + cookie.value, body: response.body };
}

function acceptGoogleToken(nonce: string, tokenEmail = email) {
  const now = Math.floor(Date.now() / 1_000);
  const claims = {
    sub: subject,
    email: tokenEmail,
    name: "Google User",
    picture: "https://example.test/avatar.png",
    email_verified: true,
    nonce,
    iss: "https://accounts.google.com",
    aud: googleClientId,
    iat: now,
    exp: now + 60,
  };
  return vi.spyOn(verifier, "verifyIdToken").mockResolvedValue(new LoginTicket(undefined, claims));
}

function submit(cookie: string) {
  return api.post("/google", { cookie, body: { credential: "synthetic-google-credential" } });
}

test("challenge stores only a nonce under the browser challenge ID with a five-minute lifetime", async () => {
  const issued = await challenge();
  expect(Object.keys(issued.body)).toEqual(["nonce"]);
  expect(issued.cookie).toMatchObject({ path: "/", sameSite: "lax", httpOnly: true, secure: true, maxAge: 300 });
  expect(Boolean(issued.nonce !== issued.cookie.value)).toBe(true);
  expect(Boolean(await api.redis.get(issued.redisKey) === issued.nonce)).toBe(true);
  const ttl = await api.redis.pTTL(issued.redisKey);
  expect(ttl).toBeGreaterThan(295_000);
  expect(ttl).toBeLessThanOrEqual(300_000);
});

test("an expired Redis challenge cannot be exchanged for a Google login", async () => {
  const issued = await challenge();
  const verify = acceptGoogleToken(issued.nonce);
  await api.redis.pExpire(issued.redisKey, 40);
  await expect.poll(() => api.redis.exists(issued.redisKey)).toBe(0);
  const response = await submit(issued.cookie.pair).expect(401);
  expect(response.body).toEqual({ error: "invalid_google_challenge" });
  expect(hasRefreshCookie(response)).toBe(false);
  expect(verify).not.toHaveBeenCalled();
});

test("verified Google signup persists a Google identity and sets a refresh cookie", async () => {
  const issued = await challenge();
  const verify = acceptGoogleToken(issued.nonce);
  const response = await submit(issued.cookie.pair).expect(200).expect("Cache-Control", "no-store");
  expect(verify).toHaveBeenCalledOnce();
  expect(verify).toHaveBeenCalledWith({
    idToken: "synthetic-google-credential",
    audience: googleClientId,
  });
  expect(Object.keys(response.body).sort()).toEqual(["accessToken", "user"]);
  expect(Object.keys(response.body.user).sort()).toEqual([
    "avatar_url", "created_at", "email", "email_verified_at", "id", "name", "updated_at",
  ]);
  expect(response.body.user).toMatchObject({ email, avatar_url: "https://example.test/avatar.png", email_verified_at: null });
  const identity = await findIdentityByProvider(api.db, "google", subject);
  expect(identity?.user_id).toBe(response.body.user.id);
  const { session } = await api.findCookieSession(responseCookie(response).value);
  expect(session.user_id).toBe(response.body.user.id);
  await supertest(api.app).get(authPath + "/me").set("Authorization", "Bearer " + response.body.accessToken)
    .expect(200, response.body.user);
  expect(responseCookie(response, challengeCookieName).expires?.getTime()).toBe(0);
  expect(await api.redis.exists(issued.redisKey)).toBe(0);
});

test("an existing Google subject signs in to its original user even when the claimed email changes", async () => {
  const first = await challenge();
  const verify = acceptGoogleToken(first.nonce);
  const initial = await submit(first.cookie.pair).expect(200);
  verify.mockRestore();

  const second = await challenge();
  acceptGoogleToken(second.nonce, "new-google-email@example.test");
  const returning = await submit(second.cookie.pair).expect(200);
  expect(returning.body.user).toEqual(initial.body.user);
  expect((await api.db.query("SELECT id FROM users")).rowCount).toBe(1);
  const original = await api.findCookieSession(responseCookie(initial).value);
  const next = await api.findCookieSession(responseCookie(returning).value);
  expect(next.session.id).not.toBe(original.session.id);
});

test("a Google verification failure consumes the challenge and issues no session", async () => {
  const issued = await challenge();
  vi.spyOn(verifier, "verifyIdToken").mockRejectedValue(new Error("Synthetic invalid credential"));
  const response = await submit(issued.cookie.pair).expect(401);
  expect(response.body).toEqual({ error: "invalid_google_credential" });
  expect(hasRefreshCookie(response)).toBe(false);
  expect(await api.redis.exists(issued.redisKey)).toBe(0);
  expect((await api.db.query("SELECT id FROM auth_sessions")).rowCount).toBe(0);
});

test("the real Google nonce check rejects a verified ticket with a mismatched nonce", async () => {
  const issued = await challenge();
  acceptGoogleToken("different-nonce");
  await submit(issued.cookie.pair).expect(401, { error: "invalid_google_credential" });
  expect(await api.redis.exists(issued.redisKey)).toBe(0);
  expect(await findIdentityByProvider(api.db, "google", subject)).toBeNull();
});

test("simultaneous use of one Google challenge admits only one request", async () => {
  const issued = await challenge();
  const verify = acceptGoogleToken(issued.nonce);
  const results = await Promise.all([submit(issued.cookie.pair), submit(issued.cookie.pair)]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 401]);
  const rejected = results.find(({ status }) => status === 401);
  expect(rejected?.body).toEqual({ error: "invalid_google_challenge" });
  await submit(issued.cookie.pair).expect(401, { error: "invalid_google_challenge" });
  expect(verify).toHaveBeenCalledOnce();
  expect((await api.db.query("SELECT id FROM auth_sessions")).rowCount).toBe(1);
});

test("a verified Google email does not automatically link an existing password account", async () => {
  await api.createPasswordUser({ email, name: "Password User", password: "synthetic-password-for-auth" });
  const issued = await challenge();
  acceptGoogleToken(issued.nonce);
  const conflict = await submit(issued.cookie.pair).expect(409, { error: "account_already_exists" });
  expect(hasRefreshCookie(conflict)).toBe(false);
  expect(await findIdentityByProvider(api.db, "google", subject)).toBeNull();
  expect((await api.db.query("SELECT id FROM auth_sessions")).rowCount).toBe(0);
});
