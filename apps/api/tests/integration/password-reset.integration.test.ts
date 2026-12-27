import { randomUUID } from "node:crypto";
import {
  createAuthIdentity, createUser, findIdentityByProvider, findUserCredentialsByEmail, findUserByEmail,
} from "@argus/database";
import { createEmailVerificationIdempotencyKey, type EmailProvider, type SendEmailResult } from "@argus/email";
import supertest, { type Response } from "supertest";
import { beforeEach, expect, test, vi } from "vitest";
import { hashPassword } from "../../src/modules/auth/auth.password.js";
import {
  emailVerificationGlobalIssuanceKey, passwordResetChallengeKey, passwordResetIssuanceKey,
} from "../../src/modules/auth/email-verification/email-verification.repository.js";
import { authPath, createIntegrationContext, hasRefreshCookie, responseCookie } from "./setup.js";

const email = "password-reset-owner@example.test";
const oldPassword = "old-synthetic-password";
const newPassword = "new-synthetic-password";
const api = createIntegrationContext({ signupOtpRecipient: email });
const { db, redis } = api;
const sendEmail = vi.hoisted(() => vi.fn<EmailProvider["sendEmail"]>());
vi.mock("@argus/email", async (importOriginal) => ({
  ...await importOriginal<typeof import("@argus/email")>(),
  getEmailProvider: () => ({ sendEmail }),
}));
const accepted = { kind: "accepted", providerMessageId: "mock-reset-message" } as const;
const invalid = { error: "invalid_password_reset" };

beforeEach(() => { sendEmail.mockReset().mockResolvedValue(accepted); });

async function passwordAccount(verified = true) {
  return createUser(db, {
    email, name: "Password Owner", password_hash: await hashPassword(oldPassword),
    email_verified_at: verified ? new Date() : null,
  });
}

function expectAccepted(response: Response) {
  expect(response.body).toEqual({ challengeId: expect.any(String), expiresInSeconds: 600, resendCooldownSeconds: 60 });
  expect(response.body.challengeId).toMatch(/^[a-f0-9-]{36}$/);
  expect(hasRefreshCookie(response)).toBe(false);
  return response.body.challengeId as string;
}

function forgot(address = email) {
  return api.post("/forgot-password", { body: { email: address }, origin: null });
}

async function issuedCode(challengeId: string) {
  const key = createEmailVerificationIdempotencyKey(challengeId);
  const delivery = () => sendEmail.mock.calls.find(([message]) => message.idempotencyKey === key);
  await expect.poll(() => Boolean(delivery())).toBe(true);
  const [message, firstAttemptAt] = delivery()!;
  expect(firstAttemptAt).toBeInstanceOf(Date);
  expect(message.recipient).toBe(email);
  const otp = message.text.match(/\b\d{6}\b/)?.[0];
  if (!otp) throw new Error("Expected an OTP delivered through the mock.");
  return otp;
}

async function challenge(address = email) {
  const challengeId = expectAccepted(await forgot(address).expect(202).expect("Cache-Control", "no-store"));
  return { challengeId, otp: await issuedCode(challengeId) };
}

function submit(input: { challengeId: string; otp: string }, address = email, password = newPassword) {
  return api.post("/reset-password", { origin: null, body: { email: address, newPassword: password, ...input } });
}

function login(password = oldPassword) {
  return api.post("/login", { body: { email, password } });
}

function protectedRead(path: string, token: string) {
  return supertest(api.app).get(path).set("Authorization", "Bearer " + token);
}

async function makeResendDue() {
  const key = passwordResetIssuanceKey(email);
  const ids = await redis.zRange(key, 0, -1);
  const now = Date.now();
  await redis.zAdd(key, ids.map((value, index) => ({ value, score: now - (ids.length - index) * 61_000 })));
}

function incorrect(otp: string) { return otp === "000000" ? "000001" : "000000"; }

async function waitForUserLocks(count: number) {
  await expect.poll(async () => {
    const { rows: [activity] } = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pg_stat_activity " +
      "WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%users%FOR UPDATE%'",
      [api.schema],
    );
    return activity.count;
  }, { timeout: 4_000 }).toBe(count);
}

test("resets a verified password, revokes every session, and invalidates pre-reset access tokens", async () => {
  const owner = await passwordAccount();
  const initial = await login().expect(200);
  const secondSession = await login().expect(200);
  const previousRefresh = responseCookie(initial);
  const otherSessionRefresh = responseCookie(secondSession);
  const before = await api.post("/refresh", { cookie: previousRefresh.pair }).expect(200);
  const rotated = responseCookie(before);
  await protectedRead(authPath + "/me", initial.body.accessToken).expect(200);

  const request = await challenge(" " + email.toUpperCase() + " ");
  expect(await redis.hGet(passwordResetChallengeKey(email), "digest")).toMatch(/^[0-9a-f]{64}$/);
  const reset = await submit({ ...request, challengeId: request.challengeId.toUpperCase() }, " " + email + " ")
    .expect(204).expect("Cache-Control", "no-store");
  expect(hasRefreshCookie(reset)).toBe(false);
  expect(await redis.exists(passwordResetChallengeKey(email))).toBe(0);
  expect(await findUserCredentialsByEmail(db, email)).toMatchObject({ id: owner.id, auth_version: 2 });

  for (const path of [authPath + "/me", "/api/v1/monitors", "/api/v1/checks", "/api/v1/notifications", "/api/v1/dashboard/overview"]) {
    await protectedRead(path, initial.body.accessToken).expect(401);
  }
  await protectedRead(authPath + "/me", before.body.accessToken).expect(401);
  for (const refreshCookie of [previousRefresh, rotated, otherSessionRefresh]) {
    await api.post("/refresh", { cookie: refreshCookie.pair }).expect(401);
    expect((await api.findCookieSession(refreshCookie.value)).session.revoked_at).toBeInstanceOf(Date);
  }
  await login().expect(401);
  const replacement = await login(newPassword).expect(200);
  await protectedRead(authPath + "/me", replacement.body.accessToken).expect(200);
  const renewed = await api.post("/refresh", { cookie: responseCookie(replacement).pair }).expect(200);
  await protectedRead(authPath + "/me", renewed.body.accessToken).expect(200);

  await expect.poll(() => sendEmail.mock.calls.length).toBe(2);
  const [confirmation, firstAttemptAt] = sendEmail.mock.calls[1];
  expect(firstAttemptAt).toBeInstanceOf(Date);
  expect(confirmation.idempotencyKey).not.toBe(createEmailVerificationIdempotencyKey(request.challengeId));
  expect(confirmation.subject).toBe("Your Argus password was changed");
  expect(confirmation.text).not.toContain(newPassword);
  expect(confirmation.text).not.toContain(request.otp);
  expect(confirmation.html).not.toContain(request.otp);
  expect((await db.query("SELECT id FROM notifications")).rowCount).toBe(0);
  await submit(request).expect(400, invalid);
});

test.each(["nonexistent", "unverified", "Google-only", "outside test recipient"] as const)(
  "returns a generic challenge without delivering to a %s account",
  async (account) => {
    const target = account === "outside test recipient" ? "other-password-owner@example.test" : email;
    if (account === "unverified") await passwordAccount(false);
    if (account === "outside test recipient") {
      await createUser(db, { email: target, name: "Other Owner", password_hash: await hashPassword(oldPassword), email_verified_at: new Date() });
    }
    if (account === "Google-only") {
      const user = await createUser(db, { email, name: "Google User", email_verified_at: new Date() });
      await createAuthIdentity(db, { user_id: user.id, provider: "google", provider_user_id: "reset-test-google" });
    }

    const before = await findUserCredentialsByEmail(db, target);
    const log = vi.spyOn(api.logger, "info");
    const response = await forgot(target).expect(202).expect("Cache-Control", "no-store");
    const challengeId = expectAccepted(response);
    const category = {
      nonexistent: "account_missing",
      unverified: "email_unverified",
      "Google-only": "password_unavailable",
      "outside test recipient": "test_recipient_mismatch",
    }[account];
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("Password reset email", {
      requestId: response.headers["x-request-id"], stage: "eligibility", category,
    }));
    const entries = JSON.stringify(log.mock.calls);
    expect(entries.includes(target)).toBe(false);
    expect(entries.includes(challengeId)).toBe(false);
    await forgot(target.toUpperCase()).expect(429).expect("Retry-After", /^[1-9]\d*$/);
    await submit({ challengeId, otp: "000000" }, target).expect(400, invalid);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await findUserCredentialsByEmail(db, target)).toEqual(before);
    if (account === "Google-only") {
      expect(await findIdentityByProvider(db, "google", "reset-test-google")).toMatchObject({ user_id: before!.id });
      await login(newPassword).expect(401);
    }
  },
);

test("returns the generic challenge even while the account lookup is blocked", async () => {
  await passwordAccount();
  const lock = await db.connect();
  let challengeId: string;
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
    challengeId = expectAccepted(await forgot().timeout({ response: 3_000 }).expect(202));
    expect(sendEmail).not.toHaveBeenCalled();
  } finally {
    await lock.query("ROLLBACK").finally(() => lock.release());
  }
  await issuedCode(challengeId);
});

test("returns before a pending provider request and hides provider failures", async () => {
  await passwordAccount();
  let complete!: (result: SendEmailResult) => void;
  sendEmail.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
  try {
    const request = forgot().timeout({ response: 3_000 });
    expectAccepted(await request.expect(202));
    await expect.poll(() => sendEmail.mock.calls.length).toBe(1);
    expectAccepted(await forgot("unknown@example.test").expect(202));
    expect(sendEmail).toHaveBeenCalledTimes(1);
  } finally {
    complete({ kind: "permanent_failure", code: "provider_rejected" });
  }
  await makeResendDue();
  sendEmail.mockRejectedValueOnce(new Error("Synthetic provider failure"));
  expectAccepted(await forgot().expect(202));
  await expect.poll(() => sendEmail.mock.calls.length).toBe(2);
});

test("rejects malformed credentials, invalid codes, and expired challenges", async () => {
  await passwordAccount();
  const request = await challenge();
  await submit(request, email, "too short").expect(400);
  await submit({ ...request, otp: "12a456" }).expect(400);
  await submit({ ...request, otp: incorrect(request.otp) }).expect(400, invalid);
  await redis.pExpire(passwordResetChallengeKey(email), 1);
  await expect.poll(() => redis.exists(passwordResetChallengeKey(email))).toBe(0);
  await submit(request).expect(400, invalid);
  await login().expect(200);
});

test("keeps signup and password reset challenges separate, including across email addresses", async () => {
  const signup = await api.post("/signup/request-otp", { body: { email }, origin: null }).expect(202);
  const signupOtp = await issuedCode(signup.body.challengeId);
  await passwordAccount();
  const resetOtp = await challenge();
  await submit({ challengeId: signup.body.challengeId, otp: signupOtp }).expect(400, invalid);
  await submit(resetOtp, "another@example.test").expect(400, invalid);
  await submit(resetOtp).expect(204);
  await expect.poll(() => sendEmail.mock.calls.length).toBe(3);
});

test("enforces resend cooldown, an hourly three-issuance limit, and replacement invalidation", async () => {
  await passwordAccount();
  const first = await challenge();
  await forgot().expect(429).expect("Retry-After", /^[1-9]\d*$/);
  await makeResendDue();
  const second = await challenge();
  await submit(first).expect(400, invalid);
  await makeResendDue();
  const response = await forgot().expect(202);
  expect(Number(response.headers["retry-after"])).toBeGreaterThan(60);
  const challengeId = expectAccepted(response);
  const third = { challengeId, otp: await issuedCode(challengeId) };
  await submit(second).expect(400, invalid);
  await makeResendDue();
  await forgot().expect(429).expect("Retry-After", /^[1-9]\d*$/);
  await submit(third).expect(204);
  await expect.poll(() => sendEmail.mock.calls.length).toBe(4);
});

test("resending cannot reset the five-attempt verification budget", async () => {
  await passwordAccount();
  const first = await challenge();
  for (let attempt = 0; attempt < 4; attempt++) {
    await submit({ ...first, otp: incorrect(first.otp) }).expect(400, invalid);
  }
  await makeResendDue();
  const replacement = await challenge();
  await submit({ ...replacement, otp: incorrect(replacement.otp) }).expect(400, invalid);
  await submit(replacement).expect(400, invalid);
  await makeResendDue();
  await forgot().expect(429);
  await login().expect(200);
});

test("applies an independent per-IP issuance limit and a global budget shared with signup", async () => {
  for (let request = 0; request < 10; request++) {
    await forgot(`dummy-${request}@example.test`).expect(202);
  }
  await forgot("another-dummy@example.test").expect(429).expect("Retry-After", /^[1-9]\d*$/);
  expect(await redis.zCard(emailVerificationGlobalIssuanceKey)).toBe(10);
  await redis.zAdd(emailVerificationGlobalIssuanceKey, Array.from({ length: 20 }, () => ({ value: randomUUID(), score: Date.now() })));
  await api.post("/signup/request-otp", { body: { email } }).expect(429).expect("Retry-After", /^[1-9]\d*$/);
  expect(sendEmail).not.toHaveBeenCalled();
});

test.each(["version change", "replacement account"] as const)("rejects a challenge after a %s", async (change) => {
  const user = await passwordAccount();
  const issued = await challenge();
  if (change === "version change") {
    await db.query("UPDATE users SET auth_version = auth_version + 1 WHERE id = $1", [user.id]);
  } else {
    await db.query("DELETE FROM users WHERE id = $1", [user.id]);
    await passwordAccount();
  }
  await submit(issued).expect(400, invalid);
  await login().expect(200);
});

test("allows only one concurrent reset for a challenge", async () => {
  await passwordAccount();
  const request = await challenge();
  const responses = await Promise.all([submit(request), submit(request)]);
  expect(responses.map(({ status }) => status).sort()).toEqual([204, 400]);
  expect(await findUserCredentialsByEmail(db, email)).toMatchObject({ auth_version: 2 });
  await expect.poll(() => sendEmail.mock.calls.length).toBe(2);
});

test("only one reset commits when two different challenges were verified against the same account version", async () => {
  const owner = await passwordAccount();
  const first = await challenge();
  const lock = await db.connect();
  const pending: Array<Promise<Response>> = [];
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [owner.id]);
    pending.push(Promise.resolve(submit(first)));
    await waitForUserLocks(1);
    await makeResendDue();
    const second = await challenge();
    pending.push(Promise.resolve(submit(second)));
    await waitForUserLocks(2);
  } finally {
    await lock.query("ROLLBACK").finally(() => lock.release());
    await Promise.allSettled(pending);
  }
  expect((await Promise.all(pending)).map(({ status }) => status)).toEqual([204, 400]);
  expect(await findUserCredentialsByEmail(db, email)).toMatchObject({ auth_version: 2 });
  await expect.poll(() => sendEmail.mock.calls.length).toBe(3);
});

test("rolls back the hash and version if session revocation fails, while keeping the OTP consumed", async () => {
  await passwordAccount();
  const loggedIn = await login().expect(200);
  const cookie = responseCookie(loggedIn);
  const before = await findUserCredentialsByEmail(db, email);
  const request = await challenge();
  await db.query("ALTER TABLE auth_sessions ADD CONSTRAINT reject_reset_revoke CHECK (revoked_at IS NULL) NOT VALID");
  try {
    await submit(request).expect(500, { error: "internal_server_error" });
    expect(await findUserCredentialsByEmail(db, email)).toEqual(before);
    expect((await api.findCookieSession(cookie.value)).session.revoked_at).toBeNull();
  } finally {
    await db.query("ALTER TABLE auth_sessions DROP CONSTRAINT reject_reset_revoke");
  }
  expect(await redis.exists(passwordResetChallengeKey(email))).toBe(0);
  await submit(request).expect(400, invalid);
  expect(sendEmail).toHaveBeenCalledTimes(1);
  await login().expect(200);
  await makeResendDue();
  await submit(await challenge()).expect(204);
  await expect.poll(() => sendEmail.mock.calls.length).toBe(3);
});

test("rejects a concurrent login and refresh that wait behind the password reset", async () => {
  const owner = await passwordAccount();
  const userSession = await login().expect(200);
  const cookie = responseCookie(userSession);
  const request = await challenge();
  const lock = await db.connect();
  const pending: Array<Promise<Response>> = [];
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [owner.id]);
    pending.push(Promise.resolve(submit(request)));
    await waitForUserLocks(1);
    pending.push(Promise.resolve(login()));
    await waitForUserLocks(2);
    pending.push(Promise.resolve(api.post("/refresh", { cookie: cookie.pair })));
    await waitForUserLocks(3);
  } finally {
    await lock.query("ROLLBACK").finally(() => lock.release());
    await Promise.allSettled(pending);
  }
  const results = await Promise.all(pending);
  expect(results.map(({ status }) => status)).toEqual([204, 401, 401]);
  expect(hasRefreshCookie(results[1])).toBe(false);
  expect((await db.query("SELECT id FROM auth_sessions WHERE revoked_at IS NULL")).rowCount).toBe(0);
  await login(newPassword).expect(200);
  await expect.poll(() => sendEmail.mock.calls.length).toBe(2);
});

test("keeps a committed reset when confirmation email delivery fails", async () => {
  await passwordAccount();
  const request = await challenge();
  sendEmail.mockRejectedValueOnce(new Error("Synthetic confirmation failure"));
  await submit(request).expect(204);
  await expect.poll(() => sendEmail.mock.calls.length).toBe(2);
  await login().expect(401);
  await login(newPassword).expect(200);
});

test("migrates an existing password account to version one without changing its credentials", async () => {
  const [, migration] = await api.migrate("down", 2);
  const originalHash = await hashPassword(oldPassword);
  try {
    expect(migration.name).toBe("016_add_user_auth_version");
    await db.query("INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)",
      ["Legacy password owner", email, originalHash]);
  } finally {
    await api.migrate("up");
  }
  expect(await findUserCredentialsByEmail(db, email)).toMatchObject({
    email, password_hash: originalHash, auth_version: 1, email_verified_at: null,
  });
  expect(await findUserByEmail(db, email)).not.toHaveProperty("auth_version");
  await login().expect(200);
});
