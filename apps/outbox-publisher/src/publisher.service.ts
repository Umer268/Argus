import {
  claimOutboxEvents,
  failExhaustedEvents,
  markOutboxPublished,
  recordOutboxFailure,
  type ClaimOutboxEventsOptions,
  type ClaimedOutboxEvent,
} from "@argus/database";
import type { createLogger } from "@argus/logger";
import type { PublicationResult, PublishableEvent } from "./publisher.router.js";
import { calculateRetryDelay } from "./publisher.retry.js";

type DatabasePool = Parameters<typeof claimOutboxEvents>[0];
type PublisherLogger = Pick<ReturnType<typeof createLogger>, "debug" | "info" | "warn" | "error">;

export interface PublisherTransport {
  checkReady(): Promise<void>;
  publish(event: PublishableEvent): Promise<PublicationResult>;
}

export interface PublisherOptions extends ClaimOutboxEventsOptions {
  retryBaseMs: number;
  retryMaxMs: number;
}

export interface PublisherIterationResult {
  claimed: number;
  published: number;
  recovered: number;
  infrastructureFailure: boolean;
}

const failureMessages = {
  invalid_payload: "Invalid outbox event payload",
  unsupported_event_type: "Unsupported outbox event type",
  enqueue_failed: "Redis enqueue failed; publication outcome may be unknown",
};
type PublicationFailure = keyof typeof failureMessages;

function logLostClaim(logger: PublisherLogger, event: ClaimedOutboxEvent) {
  logger.warn("Outbox claim expired or was replaced", { eventId: event.id, attempts: event.attempts });
}

async function recordFailure(
  pool: DatabasePool,
  event: ClaimedOutboxEvent,
  reason: PublicationFailure,
  options: PublisherOptions,
  logger: PublisherLogger,
) {
  const permanentFailure = reason !== "enqueue_failed";
  const terminal = permanentFailure || event.attempts >= options.maxAttempts;
  const retryDelayMs = terminal ? 0 : calculateRetryDelay(event.attempts, options.retryBaseMs, options.retryMaxMs);
  const updated = await recordOutboxFailure(pool, event.id, event.claim_token, {
    errorMessage: failureMessages[reason], retryDelayMs, maxAttempts: options.maxAttempts, permanentFailure,
  });
  const fields = { eventId: event.id, attempts: event.attempts, reason };
  if (!updated) logLostClaim(logger, event);
  else if (terminal) logger.error("Outbox event failed permanently", fields);
  else logger.warn("Outbox publication failed and will be retried", { ...fields, retryDelayMs });
}

async function publishClaim(
  pool: DatabasePool,
  event: ClaimedOutboxEvent,
  transport: PublisherTransport,
  options: PublisherOptions,
  logger: PublisherLogger,
): Promise<"published" | "enqueue_failed" | "unchanged"> {
  let result: PublicationResult;
  try {
    result = await transport.publish({ id: event.id, event_type: event.event_type, payload: event.payload });
  } catch {
    await recordFailure(pool, event, "enqueue_failed", options, logger);
    return "enqueue_failed";
  }
  if (result !== "enqueued") {
    await recordFailure(pool, event, result, options, logger);
    return "unchanged";
  }

  // A failed database confirmation leaves the lease in place so another publisher can retry the same job ID.
  if (!await markOutboxPublished(pool, event.id, event.claim_token)) {
    logLostClaim(logger, event);
    return "unchanged";
  }
  return "published";
}

export async function runPublisherIteration(
  pool: DatabasePool,
  transport: PublisherTransport,
  options: PublisherOptions,
  logger: PublisherLogger,
  signal?: AbortSignal,
): Promise<PublisherIterationResult> {
  const started = performance.now();
  const result = { claimed: 0, published: 0, recovered: 0, infrastructureFailure: false };
  if (signal?.aborted) return result;
  result.recovered = await failExhaustedEvents(pool, options);
  if (result.recovered > 0) logger.warn("Marked exhausted outbox events as failed", { count: result.recovered });

  if (signal?.aborted) return result;
  await transport.checkReady();
  if (signal?.aborted) return result;
  const events = await claimOutboxEvents(pool, options);
  result.claimed = events.length;
  const outcomes = await Promise.allSettled(events.map((event) => publishClaim(pool, event, transport, options, logger)));
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status === "rejected") {
      result.infrastructureFailure = true;
      logger.error("Could not update outbox event after publication attempt", { eventId: events[index].id });
    } else if (outcome.value === "published") result.published++;
    else if (outcome.value === "enqueue_failed") result.infrastructureFailure = true;
  }
  const stats = { ...result, durationMs: Math.round(performance.now() - started) };
  if (result.claimed > 0) logger.info("Outbox batch processed", stats);
  else logger.debug("Outbox batch processed", stats);
  return result;
}
