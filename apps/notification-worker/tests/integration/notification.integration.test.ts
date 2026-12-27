import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  claimNotification,
  createIncident,
  createMonitorWithState,
  createNotification,
  createUser,
  finalizeExhaustedNotifications,
  findNotificationById,
  markNotificationSent,
  recordNotificationFailure,
  resolveIncident,
  suppressNotification,
  withTransaction,
  type Notification,
  type NotificationEventType,
} from "@argus/database";
import {
  INCIDENT_OPENED,
  INCIDENT_RESOLVED,
  connectProducerRedis,
  createNotificationQueue,
  createNotificationWorker,
  createProducerRedisConnection,
  createQueueConnection,
  createWorkerRedisConnection,
} from "@argus/queue";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createIntegrationContext } from "../../../api/tests/integration/setup.js";
import { createNotificationIdempotencyKey, type EmailProvider } from "@argus/email";
import { withIncidentEmailBudget } from "../../src/incident-email-budget.js";
import { createNotificationProcessor } from "../../src/notification.processor.js";
import { createNotificationService, type NotificationServiceOptions } from "../../src/notification.service.js";

const { db, redis, redisUrl, schema, logger } = createIntegrationContext();
const recipient = "test-notification@example.test";
const sender = "Argus <argus@example.test>";
const accepted = { kind: "accepted", providerMessageId: "mock-provider-id" } as const;
const send = vi.fn<EmailProvider["sendEmail"]>();
const limits = { maxAttempts: 5, providerTimeoutMs: 20 };
const cleanups: Array<() => Promise<void>> = [];
const waitOptions = { interval: 25, timeout: 8_000 };
const runProcess = promisify(execFile);
let notification: Notification;

async function fixture(eventType: NotificationEventType = "OPENED", email = recipient) {
  const owner = await createUser(db, { name: "Test Owner", email, email_verified_at: new Date() });
  const monitor = await createMonitorWithState(db, owner.id, { name: "Probe", url: "https://example.test/" });
  return withTransaction(db, async (client) => {
    const result = await createIncident(client, {
      monitor_id: monitor.id, config_version: monitor.config_version,
      started_at: "2000-01-01T00:00:00Z", failure_reason: "TIMEOUT",
    });
    if (result.status !== "created") throw new Error("Expected fixture incident");
    const incident = eventType === "OPENED" ? result.incident : await resolveIncident(client, monitor.id, "RECOVERED");
    if (!incident) throw new Error("Expected fixture incident");
    return createNotification(client, {
      incident_id: incident.id, event_type: eventType, recipient: owner.email,
      template_data: {
        monitorId: monitor.id, startedAt: incident.started_at.toISOString(), detectedAt: incident.detected_at.toISOString(),
        resolvedAt: incident.resolved_at?.toISOString() ?? null, failureReason: "TIMEOUT",
      },
    });
  });
}

beforeEach(async () => {
  send.mockReset().mockResolvedValue(accepted);
  notification = await fixture();
});

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const payload = (row: Notification) => ({ incidentId: row.incident_id, notificationId: row.id });
const read = (row = notification) => findNotificationById(db, row.id);

function service(options: Partial<NotificationServiceOptions> = {}) {
  return createNotificationService({
    db, ...limits, claimDurationMs: 10_000, retryBaseMs: 100,
    delivery: { mode: "test", sender, recipient, provider: { sendEmail: send } }, ...options,
  });
}

function deliver(options?: Partial<NotificationServiceOptions>, row = notification) {
  return service(options)(payload(row), row.event_type);
}

test.each(["unverified", "changed"])("suppresses an allowlisted recipient whose owner email is %s", async (state) => {
  if (state === "unverified") {
    await db.query("UPDATE users SET email_verified_at = NULL WHERE email = $1", [recipient]);
  } else {
    await db.query("UPDATE users SET email = $2 WHERE email = $1", [recipient, "changed@example.test"]);
  }
  expect(await deliver()).toEqual({ status: "SUPPRESSED" });
  expect(await read()).toMatchObject({ status: "SUPPRESSED", attempts: 0, last_error: "recipient_ineligible" });
  expect(send).not.toHaveBeenCalled();
});

test("production keeps intended verified recipients and never redirects an ineligible notification", async () => {
  const other = await fixture("RESOLVED", "second-verified@example.test");
  const unverified = await fixture("OPENED", "unverified@example.test");
  await db.query("UPDATE users SET email_verified_at = NULL WHERE email = $1", [unverified.recipient]);
  const production = { delivery: { mode: "production", sender, provider: { sendEmail: send } } } as const;
  expect(await deliver(production)).toEqual({ status: "SENT" });
  expect(await deliver(production, other)).toEqual({ status: "SENT" });
  expect(await deliver(production, unverified)).toEqual({ status: "SUPPRESSED" });
  expect(send.mock.calls.map(([message]) => message.recipient)).toEqual([notification.recipient, other.recipient]);
});

test("shares the notification budget across concurrent senders and finalizes quota exhaustion", async () => {
  const other = await fixture("RESOLVED", "second-budget@example.test");
  const budgetKey = "incident-budget-fixture";
  const production = () => ({
    delivery: {
      mode: "production", sender,
      provider: withIncidentEmailBudget({ sendEmail: send }, async () => redis, { daily: 1, monthly: 2 }, budgetKey),
    },
  } as const);
  const results = await Promise.all([deliver(production()), deliver(production(), other)]);
  expect(results.map(({ status }) => status).sort()).toEqual(["FAILED", "SENT"]);
  expect(await read(results[0].status === "FAILED" ? notification : other)).toMatchObject({
    last_error: "incident_budget_exhausted", attempts: 1, next_attempt_at: null,
  });
  expect(send).toHaveBeenCalledTimes(1);
});

function prepared(row = notification) {
  return {
    sender, recipient: row.recipient, subject: "Argus: Incident opened", html: "<p>Incident</p>", text: "Incident",
    idempotencyKey: createNotificationIdempotencyKey(row.id),
  };
}

async function claim(row = notification) {
  const acquired = await claimNotification(db, row.id, { ...limits, claimDurationMs: 10_000, preparedEmail: prepared(row) });
  if (!acquired) throw new Error("Expected a delivery claim");
  return acquired;
}

async function expireClaim(row = notification) {
  await db.query("UPDATE notifications SET claim_expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", [row.id]);
}

async function makeRetryDue(row = notification) {
  await db.query("UPDATE notifications SET next_attempt_at = NOW() WHERE id = $1", [row.id]);
}

async function openQueue() {
  const prefix = `${schema}:notification-worker`;
  const client = createProducerRedisConnection(redisUrl);
  client.on("error", () => {});
  cleanups.push(async () => { if (client.isOpen) client.destroy(); });
  await connectProducerRedis(client);
  const queue = createNotificationQueue(createQueueConnection(client), prefix);
  queue.on("error", () => {});
  cleanups.push(() => queue.close());

  async function openWorker(options: Partial<NotificationServiceOptions> = {}) {
    const connection = createWorkerRedisConnection(redisUrl, () => {});
    const worker = createNotificationWorker(connection, createNotificationProcessor(service(options), logger), {
      name: randomUUID(), prefix, concurrency: 1, lockDuration: 10_000, stalledInterval: 1_000,
      maxStalledCount: 5, rateLimitMax: 50, rateLimitDurationMs: 1_000,
    });
    worker.on("error", () => {});
    cleanups.push(async () => { try { await worker.close(); } finally { connection.disconnect(); } });
    await worker.waitUntilReady();
    void worker.run().catch(() => {});
    return worker;
  }

  return { queue, openWorker, add: (row = notification) => queue.add(
    row.event_type === "OPENED" ? INCIDENT_OPENED : INCIDENT_RESOLVED, payload(row), { jobId: randomUUID() },
  ) };
}

test("commits SENT for the eligible notification and suppresses the ineligible recovery without redirecting it", async () => {
  const resolved = await fixture("RESOLVED", "resolved@example.test");
  const { add, openWorker } = await openQueue();
  await openWorker();
  send.mockImplementationOnce(async (email, firstAttemptAt) => {
    expect(await read()).toMatchObject({ status: "PENDING", attempts: 1, prepared_email: email, first_attempt_at: firstAttemptAt });
    return accepted;
  });
  const job = await add();
  const restricted = await add(resolved);
  await expect.poll(() => job.getState(), waitOptions).toBe("completed");
  await expect.poll(() => restricted.getState(), waitOptions).toBe("completed");
  expect(await read()).toMatchObject({
    status: "SENT", attempts: 1, provider_message_id: accepted.providerMessageId, sent_at: expect.any(Date),
    completed_at: expect.any(Date), claim_token: null, claim_expires_at: null, delivery_uncertain: false,
  });
  expect(await read(resolved)).toMatchObject({ status: "SUPPRESSED", attempts: 0 });
  expect(send).toHaveBeenCalledTimes(1);
});

test("a completed job can be evicted and replayed without sending its email twice", async () => {
  const { queue, openWorker } = await openQueue();
  await openWorker();
  const jobId = randomUUID();
  const first = await queue.add(INCIDENT_OPENED, payload(notification), { jobId });
  await expect.poll(() => first.getState(), waitOptions).toBe("completed");
  await first.remove();
  expect(await queue.getJob(jobId)).toBeUndefined();

  const replay = await queue.add(INCIDENT_OPENED, payload(notification), { jobId });
  await expect.poll(() => replay.getState(), waitOptions).toBe("completed");
  expect((await queue.getJob(jobId))?.returnvalue).toEqual({ status: "terminal" });
  expect(await read()).toMatchObject({ status: "SENT", attempts: 1 });
  expect(send).toHaveBeenCalledTimes(1);
});

test("a graceful close waits for the active send and its database confirmation", async () => {
  const { add, openWorker } = await openQueue();
  const worker = await openWorker();
  let complete!: () => void;
  const waitForSend = new Promise<void>((resolve) => { complete = resolve; });
  send.mockImplementationOnce(async () => { await waitForSend; return accepted; });
  const job = await add();
  try {
    await expect.poll(() => send.mock.calls.length, waitOptions).toBe(1);
    const closing = worker.close();
    expect(await job.getState()).toBe("active");
    expect(await read()).toMatchObject({ status: "PENDING", claim_token: expect.any(String) });
    complete();
    await closing;
    expect(await job.getState()).toBe("completed");
    expect(await read()).toMatchObject({ status: "SENT", claim_token: null });
  } finally {
    complete();
  }
});

test("two workers defer a duplicate during an active claim with no extra delivery attempt", async () => {
  const { add, openWorker, queue } = await openQueue();
  await openWorker();
  await openWorker();
  let complete!: () => void;
  const waitForSend = new Promise<void>((resolve) => { complete = resolve; });
  send.mockImplementationOnce(async () => { await waitForSend; return accepted; });
  const original = await add();
  try {
    await expect.poll(() => send.mock.calls.length, waitOptions).toBe(1);
    const duplicate = await add();
    await expect.poll(() => duplicate.getState(), waitOptions).toBe("delayed");
    expect(await queue.getJob(duplicate.id!)).toMatchObject({ attemptsMade: 0 });
    expect(await read()).toMatchObject({ status: "PENDING", attempts: 1 });
    complete();
    await expect.poll(() => original.getState(), waitOptions).toBe("completed");
    await duplicate.promote();
    await expect.poll(() => duplicate.getState(), waitOptions).toBe("completed");
    expect(await read()).toMatchObject({ status: "SENT", attempts: 1 });
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    complete();
  }
});

test("validates queue input and verifies incident IDs and event types before processing", async () => {
  const { queue, openWorker } = await openQueue();
  await openWorker();
  const malformed = await queue.add(INCIDENT_OPENED, { ...payload(notification), notificationId: "invalid" }, { jobId: randomUUID() });
  const wrongType = await queue.add(INCIDENT_RESOLVED, payload(notification), { jobId: randomUUID() });
  const wrongIncident = await queue.add(INCIDENT_OPENED, { ...payload(notification), incidentId: randomUUID() }, { jobId: randomUUID() });
  const missing = await queue.add(INCIDENT_OPENED, { ...payload(notification), notificationId: randomUUID() }, { jobId: randomUUID() });
  for (const job of [malformed, wrongType, wrongIncident]) {
    await expect.poll(() => job.getState(), waitOptions).toBe("failed");
    expect(await queue.getJob(job.id!)).toMatchObject({ attemptsMade: 1 });
  }
  await expect.poll(() => missing.getState(), waitOptions).toBe("completed");
  expect(await read()).toMatchObject({ status: "PENDING", attempts: 0 });
  expect(send).not.toHaveBeenCalled();
});

test("persists the exact recovery email and retry time and resends the snapshot after a temporary failure", async () => {
  const resolved = await fixture("RESOLVED", "resolved@example.test");
  const { add, openWorker, queue } = await openQueue();
  const delivery = { mode: "test", sender, recipient: resolved.recipient, provider: { sendEmail: send } } as const;
  const worker = await openWorker({ delivery, frontendOrigin: "https://app.example.test" });
  send.mockResolvedValueOnce({ kind: "retryable_failure", code: "temporary_provider_failure", retryAfterMs: 30_000 });
  const before = Date.now();
  const job = await add(resolved);
  await expect.poll(() => job.getState(), waitOptions).toBe("delayed");
  expect(await queue.getJob(job.id!)).toMatchObject({ attemptsMade: 0 });
  const pending = await read(resolved);
  expect(pending?.next_attempt_at?.getTime()).toBeGreaterThanOrEqual(before + 30_000);
  expect(pending).toMatchObject({ status: "PENDING", attempts: 1, claim_token: null, delivery_uncertain: true,
    last_error: "temporary_provider_failure" });
  expect(pending?.prepared_email).toMatchObject({
    sender, subject: "Argus: Incident resolved",
    text: expect.stringContaining(`https://app.example.test/app/incidents/${resolved.incident_id}`),
    idempotencyKey: `argus-notification/${resolved.id}`,
  });
  expect(pending?.prepared_email?.text).toContain("Recovered at");
  expect(send).toHaveBeenCalledTimes(1);

  await db.query("UPDATE notifications SET template_data = '{}'::jsonb WHERE id = $1", [resolved.id]);
  await worker.close();
  await openWorker({ delivery, frontendOrigin: "https://new.example.test" });
  await makeRetryDue(resolved);
  await job.promote();
  await expect.poll(() => job.getState(), waitOptions).toBe("completed");
  expect(await queue.getJob(job.id!)).toMatchObject({ returnvalue: { status: "SENT" } });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(await read(resolved)).toMatchObject({ status: "SENT", attempts: 2, prepared_email: pending!.prepared_email,
    delivery_uncertain: false, next_attempt_at: null });
});

test("sends an already prepared legacy email unchanged after an expired claim", async () => {
  const previous = await claim();
  await expireClaim();
  expect(await deliver({ frontendOrigin: "https://app.example.test" })).toEqual({ status: "SENT" });
  expect(send).toHaveBeenCalledExactlyOnceWith(previous.prepared_email, previous.first_attempt_at);
  expect(await read()).toMatchObject({ prepared_email: previous.prepared_email, attempts: 2 });
});

test("honors Retry-After across duplicate jobs and resends the same key and payload when due", async () => {
  const { add, openWorker, queue } = await openQueue();
  await openWorker();
  send.mockResolvedValueOnce({ kind: "retryable_failure", code: "rate_limit_exceeded", retryAfterMs: 30_000 });

  const first = await add();
  await expect.poll(() => first.getState(), waitOptions).toBe("delayed");
  const pending = await read();
  expect(pending).toMatchObject({ status: "PENDING", attempts: 1, delivery_uncertain: false, last_error: "rate_limit_exceeded" });
  expect(pending!.next_attempt_at!.getTime() - pending!.first_attempt_at!.getTime()).toBeGreaterThanOrEqual(30_000);
  expect(await queue.getJob(first.id!)).toMatchObject({ attemptsMade: 0, delay: expect.any(Number) });

  const duplicate = await add();
  await expect.poll(() => duplicate.getState(), waitOptions).toBe("delayed");
  expect(await read()).toEqual(pending);
  expect(send).toHaveBeenCalledTimes(1);

  await makeRetryDue();
  await first.promote();
  await expect.poll(() => first.getState(), waitOptions).toBe("completed");
  await duplicate.promote();
  await expect.poll(() => duplicate.getState(), waitOptions).toBe("completed");
  expect(await read()).toMatchObject({ status: "SENT", attempts: 2, prepared_email: pending!.prepared_email });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});

test.each(["validation_error", "daily_quota_exceeded", "monthly_quota_exceeded"] as const)(
  "finalizes an unambiguous %s without retrying", async (code) => {
    const { add, openWorker, queue } = await openQueue();
    await openWorker();
    send.mockResolvedValueOnce(code === "validation_error" ? { kind: "permanent_failure", code }
      : { kind: "quota_exhausted", code, retryAfterMs: 5000 });
    const job = await add();
    await expect.poll(() => job.getState(), waitOptions).toBe("completed");
    expect(await queue.getJob(job.id!)).toMatchObject({ returnvalue: { status: "FAILED" } });
    expect(await read()).toMatchObject({ status: "FAILED", attempts: 1, last_error: code, completed_at: expect.any(Date),
      claim_token: null, delivery_uncertain: false, next_attempt_at: null });
    expect(send).toHaveBeenCalledTimes(1);
  },
);

test("an ambiguous provider timeout stays retryable and becomes UNKNOWN when its attempt budget is reached", async () => {
  const { add, openWorker, queue } = await openQueue();
  await openWorker({ maxAttempts: 2, retryBaseMs: 30_000 });
  send.mockResolvedValue({ kind: "uncertain", code: "request_timeout" });
  const job = await add();
  await expect.poll(() => job.getState(), waitOptions).toBe("delayed");
  const first = await read();
  expect(first).toMatchObject({ status: "PENDING", attempts: 1, delivery_uncertain: true, last_error: "request_timeout",
    provider_message_id: null, sent_at: null, completed_at: null });

  await makeRetryDue();
  await job.promote();
  await expect.poll(() => job.getState(), waitOptions).toBe("completed");
  expect(await queue.getJob(job.id!)).toMatchObject({ returnvalue: { status: "UNKNOWN" } });
  expect(await read()).toMatchObject({ status: "UNKNOWN", attempts: 2, delivery_uncertain: true, provider_message_id: null,
    sent_at: null, completed_at: expect.any(Date), first_attempt_at: first!.first_attempt_at, next_attempt_at: null });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});

test("preserves an uncertain outcome when a later request fails permanently", async () => {
  send.mockRejectedValueOnce(new Error("Private provider error"))
    .mockResolvedValueOnce({ kind: "permanent_failure", code: "authentication_error" });
  expect(await deliver()).toMatchObject({ status: "deferred" });
  expect(await read()).toMatchObject({ last_error: "network_error", delivery_uncertain: true, attempts: 1 });
  await makeRetryDue();
  expect(await deliver()).toEqual({ status: "UNKNOWN" });
  expect(await read()).toMatchObject({ status: "UNKNOWN", delivery_uncertain: true, attempts: 2, claim_token: null });
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});

test.each(["request_timeout", "invalid_idempotent_request"] as const)("finalizes %s as UNKNOWN when it cannot safely retry", async (code) => {
  send.mockResolvedValueOnce({ kind: "uncertain", code });
  expect(await deliver({ maxAttempts: code === "request_timeout" ? 1 : 5 })).toEqual({ status: "UNKNOWN" });
  expect(await read()).toMatchObject({ status: "UNKNOWN", attempts: 1, delivery_uncertain: true, last_error: code });
});

test("finalizes confirmed rate-limit failures when the budget or the retry window is exhausted", async () => {
  send.mockResolvedValueOnce({ kind: "retryable_failure", code: "rate_limit_exceeded", retryAfterMs: 5000 });
  expect(await deliver({ maxAttempts: 1 })).toEqual({ status: "FAILED" });
  expect(await read()).toMatchObject({ status: "FAILED", attempts: 1, last_error: "rate_limit_exceeded", delivery_uncertain: false });

  const lateRetry = await fixture("OPENED", "rate-limited@example.test");
  send.mockResolvedValueOnce({ kind: "retryable_failure", code: "rate_limit_exceeded", retryAfterMs: 24 * 60 * 60 * 1000 });
  expect(await deliver({ delivery: { mode: "test", sender, recipient: lateRetry.recipient, provider: { sendEmail: send } } }, lateRetry))
    .toEqual({ status: "FAILED" });
  expect(await read(lateRetry)).toMatchObject({ status: "FAILED", attempts: 1, next_attempt_at: null, delivery_uncertain: false });
});

test("an expired claim is recoverable and an obsolete token cannot confirm or fail delivery", async () => {
  const original = await claim();
  expect(await suppressNotification(db, original.id)).toBeNull();
  await expireClaim();
  expect(await markNotificationSent(db, original.id, original.claim_token, "late-provider-id")).toBe(false);
  const replacement = await claim();
  expect(replacement.claim_token).not.toBe(original.claim_token);
  expect(replacement).toMatchObject({ attempts: 2, delivery_uncertain: true, prepared_email: original.prepared_email,
    first_attempt_at: original.first_attempt_at });
  expect(await markNotificationSent(db, original.id, original.claim_token, "obsolete-provider-id")).toBe(false);
  expect(await recordNotificationFailure(db, original.id, original.claim_token, {
    ...limits, errorCode: "stale_error", uncertain: false,
  })).toBeNull();
  expect(await markNotificationSent(db, replacement.id, replacement.claim_token, accepted.providerMessageId)).toBe(true);
  expect(await read()).toMatchObject({ status: "SENT", attempts: 2, provider_message_id: accepted.providerMessageId });
});

test("replays the same prepared email after provider acceptance followed by a database confirmation failure", async () => {
  const { queue, add, openWorker } = await openQueue();
  await openWorker();
  await db.query("ALTER TABLE notifications ADD CONSTRAINT reject_sent CHECK (status <> 'SENT') NOT VALID");
  const job = await add();
  try {
    await expect.poll(() => job.getState(), waitOptions).toBe("delayed");
    expect(await queue.getJob(job.id!)).toMatchObject({ attemptsMade: 0 });
    expect(await read()).toMatchObject({ status: "PENDING", attempts: 1, claim_token: expect.any(String),
      prepared_email: send.mock.calls[0][0] });
  } finally {
    await db.query("ALTER TABLE notifications DROP CONSTRAINT reject_sent");
  }
  await expireClaim();
  await job.promote();
  await expect.poll(() => job.getState(), waitOptions).toBe("completed");
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(await read()).toMatchObject({ status: "SENT", provider_message_id: accepted.providerMessageId, attempts: 2 });
});

test("closes an abandoned attempt after 23 hours and skips the provider call", async () => {
  await claim();
  await expireClaim();
  await db.query("UPDATE notifications SET first_attempt_at = NOW() - INTERVAL '23 hours' WHERE id = $1", [notification.id]);
  expect(await deliver()).toEqual({ status: "UNKNOWN" });
  expect(await read()).toMatchObject({ status: "UNKNOWN", delivery_uncertain: true, last_error: "idempotency_window_expired" });
  expect(send).not.toHaveBeenCalled();
});

test("exhaustion sweeps are bounded and leave active claims for their owner", async () => {
  await claim();
  const abandoned = await fixture("OPENED", "abandoned@example.test");
  const active = await fixture("OPENED", "active@example.test");
  for (const row of [abandoned, active]) await claim(row);
  for (const row of [notification, abandoned]) await expireClaim(row);
  const options = { ...limits, maxAttempts: 1, batchSize: 1 };
  expect(await Promise.all([finalizeExhaustedNotifications(db, options), finalizeExhaustedNotifications(db, options)])).toEqual([1, 1]);
  expect(await finalizeExhaustedNotifications(db, options)).toBe(0);
  for (const row of [notification, abandoned]) {
    expect(await read(row)).toMatchObject({ status: "UNKNOWN", attempts: 1, claim_token: null, delivery_uncertain: true });
  }
  expect(await read(active)).toMatchObject({ status: "PENDING", claim_token: expect.any(String) });
});

test("disabled delivery leaves the row alone; ineligible recipients are suppressed without redirecting", async () => {
  expect(await deliver({ delivery: { mode: "disabled" } })).toEqual({ status: "disabled" });
  expect(await read()).toEqual(notification);
  const other = await fixture("OPENED", "other-user@example.test");
  expect(await deliver(undefined, other)).toEqual({ status: "SUPPRESSED" });
  expect(await read(other)).toMatchObject({ status: "SUPPRESSED", attempts: 0, recipient: other.recipient, prepared_email: null });
  expect(send).not.toHaveBeenCalled();
});

test("disabled application startup exits without consuming notification jobs", async () => {
  const { add } = await openQueue();
  const job = await add();
  expect(await job.getState()).toBe("waiting");
  const workerEntry = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
  const { stdout, stderr } = await runProcess(process.execPath, [workerEntry], {
    // Invalid endpoints and empty credentials make accidental enabled startup fail closed.
    env: {
      ...process.env, NODE_ENV: "test", EMAIL_DELIVERY_MODE: "disabled", EMAIL_PROVIDER_TIMEOUT_MS: "10000",
      DATABASE_URL: "", REDIS_URL: "", RESEND_API_KEY: "", EMAIL_FROM: "", RESEND_TEST_RECIPIENT: "",
    },
    timeout: 8_000,
  });
  expect(stderr).toBe("");
  expect(stdout).toContain("Notification delivery is disabled");
  expect(await job.getState()).toBe("waiting");
  expect(await read()).toEqual(notification);
  expect(send).not.toHaveBeenCalled();
});
